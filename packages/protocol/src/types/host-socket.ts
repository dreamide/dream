// The host socket's messages, by channel and type (host-socket-messages.js
// lists them). Every message names its `channel` and `type`; a side drops a
// channel or type it does not know.
import type { CatalogEvent } from "./catalog-events.js";
import type {
  TerminalDataEvent,
  TerminalOutputAcknowledgment,
  TerminalStatusEvent,
} from "./terminals.js";

/** What every message carries, whatever its channel. */
export interface HostSocketEnvelope {
  channel: string;
  type: string;
}

// ── terminal ────────────────────────────────────────────────────────────

/** Output, in order; replayed batches carry their generation and sequence. */
export type TerminalDataMessage = {
  channel: "terminal";
  type: "data";
} & TerminalDataEvent;
export type TerminalStatusMessage = {
  channel: "terminal";
  type: "status";
} & TerminalStatusEvent;
export interface TerminalInputMessage {
  channel: "terminal";
  type: "input";
  sessionId: string;
  data: string;
}
export interface TerminalResizeMessage {
  channel: "terminal";
  type: "resize";
  sessionId: string;
  cols: number;
  rows: number;
}
/** Output received, so the Host may let go of it. */
export type TerminalAckMessage = {
  channel: "terminal";
  type: "ack";
} & TerminalOutputAcknowledgment;
/** A fresh client asks for every running session (it has no cursors). */
export interface TerminalDiscoverMessage {
  channel: "terminal";
  type: "discover";
}
/** Where a client's terminals' output stopped: the channel's resume cursor. */
export type TerminalCursor = {
  sessionId: string;
  generation: string | null;
  sequence: number;
}[];

// ── catalog ─────────────────────────────────────────────────────────────

/** Where a client is in the catalog's log: the channel's resume cursor. */
export interface CatalogCursor {
  /** The Host process's; a new epoch means start over. */
  epoch: string;
  seq: number;
}
export type CatalogEventMessage = {
  channel: "catalog";
  type: "event";
  event: CatalogEvent;
} & CatalogCursor;
/** The client must re-read the catalog; events continue from here. */
export type CatalogResetMessage = {
  channel: "catalog";
  type: "reset";
} & CatalogCursor;

// ── browser ─────────────────────────────────────────────────────────────

/** A window's open Projects, whose browser tool calls it runs. */
export interface BrowserProjectsMessage {
  channel: "browser";
  type: "projects";
  projectIds: string[];
}
/** A browser tool call for the window to run. */
export interface BrowserCallMessage {
  channel: "browser";
  type: "call";
  id: string;
  projectId: string;
  tool: string;
  args: Record<string, unknown>;
}
export interface BrowserResultMessage {
  channel: "browser";
  type: "result";
  id: string;
  /** The tool's MCP content. */
  result: unknown;
}
export interface BrowserErrorMessage {
  channel: "browser";
  type: "error";
  id: string;
  message: string;
}
/** A window's open Projects: the channel's resume cursor. */
export type BrowserCursor = { projectIds: string[] } | null;

// ── host ────────────────────────────────────────────────────────────────

/** Sent first on every (re)connect: where each channel stopped. */
export interface HostResumeMessage {
  channel: "host";
  type: "resume";
  cursors: {
    terminal?: TerminalCursor;
    catalog?: CatalogCursor | null;
    browser?: BrowserCursor;
  };
}

/** What a Host sends a client. */
export type HostSocketToClient =
  | TerminalDataMessage
  | TerminalStatusMessage
  | CatalogEventMessage
  | CatalogResetMessage
  | BrowserCallMessage;

/** What a client sends a Host. */
export type HostSocketToHost =
  | TerminalInputMessage
  | TerminalResizeMessage
  | TerminalAckMessage
  | TerminalDiscoverMessage
  | BrowserProjectsMessage
  | BrowserResultMessage
  | BrowserErrorMessage
  | HostResumeMessage;
