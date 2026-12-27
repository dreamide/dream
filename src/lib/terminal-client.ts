/**
 * The terminal client: the renderer's one way to run terminals on the host.
 *
 * Starting, stopping and listing go through the route client's JSON routes.
 * Everything that streams (output and status from the host; input, resizes
 * and acknowledgments to it) is the host socket's terminal channel
 * (host-socket.ts; packages/host/src/api/terminals/terminal-stream.js). Its resume
 * cursor is where each live session's output stopped, so a reconnect
 * resends only what was missed; a batch received twice (live, then again in
 * the replay) is delivered once.
 */

import { TERMINAL_CHANNEL } from "@dream/protocol/host-socket-messages.js";
import type {
  HostSocketEnvelope,
  TerminalAckMessage,
  TerminalCursor,
  TerminalDataMessage,
  TerminalInputMessage,
  TerminalResizeMessage,
  TerminalStatusMessage,
} from "@dream/protocol/types/host-socket.js";
import type { TerminalStartResponse } from "@dream/protocol/types/terminals.js";
import type {
  StartTerminalPayload,
  TerminalDataEvent,
  TerminalInputPayload,
  TerminalOutputAcknowledgment,
  TerminalOutputDiagnostics,
  TerminalResizePayload,
  TerminalShellOption,
  TerminalStatusEvent,
} from "@/types/ide";
import { type ApiClient, apiClient } from "./api-client";
import {
  type HostSocketClient,
  type HostSocketMessage,
  hostSocketClient,
} from "./host-socket";

export { TERMINAL_CHANNEL };

type TerminalRoutes = Pick<
  ApiClient,
  | "terminalDiagnostics"
  | "terminalShells"
  | "terminalStart"
  | "terminalStop"
  | "terminalStopAll"
>;

export interface TerminalClientOptions {
  api?: TerminalRoutes;
  socket?: HostSocketClient;
  /** The host the terminals run on; the local host when absent. */
}

export interface TerminalClient {
  detectShells(): Promise<TerminalShellOption[]>;
  start(payload: StartTerminalPayload): Promise<TerminalStartResponse>;
  stop(sessionId: string): Promise<boolean>;
  stopAll(options?: { keepalive?: boolean }): Promise<boolean>;
  getDiagnostics(): Promise<TerminalOutputDiagnostics[]>;
  sendInput(payload: TerminalInputPayload): void;
  resize(payload: TerminalResizePayload): void;
  acknowledge(payload: TerminalOutputAcknowledgment): void;
  onData(listener: (event: TerminalDataEvent) => void): () => void;
  onStatus(listener: (event: TerminalStatusEvent) => void): () => void;
}

interface Cursor {
  generation: string | null;
  sequence: number;
}

const withoutEnvelope = <Message extends HostSocketEnvelope>({
  channel: _channel,
  type: _type,
  ...rest
}: Message) => rest;

/** Output the host sent, as the Protocol has it; anything else is dropped. */
const isDataMessage = (
  message: HostSocketMessage,
): message is HostSocketMessage & TerminalDataMessage =>
  message.type === "data" &&
  typeof message.sessionId === "string" &&
  typeof message.chunk === "string";

/** A session's status the host sent, as the Protocol has it. */
const isStatusMessage = (
  message: HostSocketMessage,
): message is HostSocketMessage & TerminalStatusMessage =>
  message.type === "status" &&
  typeof message.sessionId === "string" &&
  (message.status === "running" || message.status === "stopped");

export const createTerminalClient = ({
  api = apiClient,
  socket = hostSocketClient,
}: TerminalClientOptions = {}): TerminalClient => {
  const dataListeners = new Set<(event: TerminalDataEvent) => void>();
  const statusListeners = new Set<(event: TerminalStatusEvent) => void>();
  /** Where each live session's output stopped, as last received. */
  const cursors = new Map<string, Cursor>();

  const receive = (message: HostSocketMessage) => {
    if (isDataMessage(message)) {
      const data: TerminalDataEvent =
        withoutEnvelope<TerminalDataMessage>(message);
      if (data.generation !== undefined && data.sequence !== undefined) {
        const cursor = cursors.get(data.sessionId);
        // A batch already received (sent live and again by the replay).
        if (
          cursor?.generation === data.generation &&
          data.sequence <= cursor.sequence
        ) {
          return;
        }
        cursors.set(data.sessionId, {
          generation: data.generation,
          sequence: data.sequence,
        });
      }
      for (const listener of dataListeners) listener(data);
      return;
    }

    if (isStatusMessage(message)) {
      const status: TerminalStatusEvent =
        withoutEnvelope<TerminalStatusMessage>(message);
      if (status.status === "stopped") cursors.delete(status.sessionId);
      else if (!cursors.has(status.sessionId)) {
        cursors.set(status.sessionId, { generation: null, sequence: 0 });
      }
      for (const listener of statusListeners) listener(status);
    }
  };

  socket.register({
    name: TERMINAL_CHANNEL,
    cursor: (): TerminalCursor =>
      [...cursors].map(([sessionId, cursor]) => ({ sessionId, ...cursor })),
    receive,
  });

  // Input typed while disconnected waits only briefly: after an outage it
  // is dropped, not replayed into a shell that may have moved on.
  const send = (
    message: TerminalInputMessage | TerminalResizeMessage | TerminalAckMessage,
  ) => socket.send(message, { replay: message.type !== "input" });

  const listen = <Listener>(listeners: Set<Listener>, listener: Listener) => {
    listeners.add(listener);
    const release = socket.retain();
    return () => {
      listeners.delete(listener);
      release();
    };
  };

  return {
    detectShells: () => api.terminalShells({}),

    start: (payload) => {
      // Output can arrive before the socket is open; a cursor from the
      // start means the resume asks for all of it.
      cursors.set(payload.sessionId, { generation: null, sequence: 0 });
      socket.connect();
      return api.terminalStart(payload);
    },

    stop: (sessionId) => {
      cursors.delete(sessionId);
      return api.terminalStop({ sessionId });
    },

    stopAll: (options) =>
      api.terminalStopAll({}, { keepalive: options?.keepalive }),

    getDiagnostics: () => api.terminalDiagnostics({}),

    sendInput: ({ sessionId, data }) =>
      send({ channel: TERMINAL_CHANNEL, type: "input", sessionId, data }),

    resize: ({ sessionId, cols, rows }) =>
      send({
        channel: TERMINAL_CHANNEL,
        type: "resize",
        sessionId,
        cols,
        rows,
      }),

    acknowledge: ({ sessionId, generation, sequence }) =>
      send({
        channel: TERMINAL_CHANNEL,
        type: "ack",
        sessionId,
        generation,
        sequence,
      }),

    onData: (listener) => listen(dataListeners, listener),

    onStatus: (listener) => listen(statusListeners, listener),
  };
};

export const terminalClient = createTerminalClient();
