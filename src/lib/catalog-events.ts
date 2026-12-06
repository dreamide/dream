/**
 * Host catalog changes, client side: the host socket's catalog channel
 * (packages/host/src/api/host-socket/catalog-events.js).
 *
 * Events arrive in order, stamped {epoch, seq}. The client keeps the last
 * cursor it saw and resumes from it. When the host cannot replay from there
 * (a first connect, a restarted host, a cursor older than the host keeps)
 * it sends `reset`, and whoever holds the catalog must refetch it from the
 * JSON routes; events after that apply on top. An event from an epoch the
 * client has not been reset into is treated as a reset too.
 *
 * Only the event kinds this client's Protocol lists reach its listeners
 * (@dream/protocol/catalog-events.js): a newer Host's other kinds move the
 * cursor and are otherwise ignored.
 */
import { isCatalogEventKind } from "@dream/protocol/catalog-events.js";
import { CATALOG_CHANNEL } from "@dream/protocol/host-socket-messages.js";
import type { CatalogEvent } from "@dream/protocol/types/catalog-events.js";
import type { CatalogCursor } from "@dream/protocol/types/host-socket.js";
import { LOCAL_HOST_ID } from "./host-routing";
import {
  getHostSocketClient,
  type HostSocketClient,
  type HostSocketMessage,
  hostSocketClient,
} from "./host-socket";

export type { CatalogCursor, CatalogEvent };
export { CATALOG_CHANNEL };

export interface CatalogEventsClient {
  /** Each change, once, in order. */
  onEvent(
    listener: (event: CatalogEvent, cursor: CatalogCursor) => void,
  ): () => void;
  /** The catalog must be refetched; events continue from `cursor`. */
  onReset(listener: (cursor: CatalogCursor) => void): () => void;
  getCursor(): CatalogCursor | null;
}

export const createCatalogEventsClient = ({
  socket = hostSocketClient,
}: {
  socket?: HostSocketClient;
} = {}): CatalogEventsClient => {
  const eventListeners = new Set<
    (event: CatalogEvent, cursor: CatalogCursor) => void
  >();
  const resetListeners = new Set<(cursor: CatalogCursor) => void>();
  let cursor: CatalogCursor | null = null;

  const reset = (next: CatalogCursor) => {
    cursor = next;
    for (const listener of resetListeners) listener(next);
  };

  const receive = (message: HostSocketMessage) => {
    const { epoch, seq } = message;
    if (typeof epoch !== "string" || typeof seq !== "number") return;

    if (message.type === "reset") {
      reset({ epoch, seq });
      return;
    }
    if (message.type !== "event") return;

    if (!cursor || cursor.epoch !== epoch) {
      // Nothing to apply this on top of: start over from here.
      reset({ epoch, seq });
      return;
    }
    if (seq <= cursor.seq) return;
    cursor = { epoch, seq };
    const event = message.event as { kind?: unknown } | null;
    if (!event || !isCatalogEventKind(event.kind)) return;
    for (const listener of eventListeners)
      listener(event as CatalogEvent, cursor);
  };

  socket.register({ name: CATALOG_CHANNEL, cursor: () => cursor, receive });

  const listen = <Listener>(listeners: Set<Listener>, listener: Listener) => {
    listeners.add(listener);
    const release = socket.retain();
    return () => {
      listeners.delete(listener);
      release();
    };
  };

  return {
    onEvent: (listener) => listen(eventListeners, listener),
    onReset: (listener) => listen(resetListeners, listener),
    getCursor: () => cursor,
  };
};

const catalogEventsClients = new Map<string, CatalogEventsClient>();

/** The app's catalog events from `hostId`, created on first use. */
export const getCatalogEventsClient = (hostId: string = LOCAL_HOST_ID) => {
  let client = catalogEventsClients.get(hostId);
  if (!client) {
    client = createCatalogEventsClient({ socket: getHostSocketClient(hostId) });
    catalogEventsClients.set(hostId, client);
  }
  return client;
};

/** Drops the cached catalog events client for a forgotten host. */
export const forgetCatalogEventsClient = (hostId: string) => {
  catalogEventsClients.delete(hostId);
};

/** The app's catalog events, from the local host. */
export const catalogEventsClient = getCatalogEventsClient(LOCAL_HOST_ID);
