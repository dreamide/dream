// The catalog channel's events, by kind (catalog-events.js lists the
// kinds): each change to a Host's catalog, as every client that sees it is
// told. A client ignores a kind it does not know.
import type { AgentTurnEnding } from "../agent-turn-contract.js";
import type { BotRecord } from "./bots.js";

/**
 * Who made the change: the client that asked for it (its
 * `x-dream-client-id`), "host" for the Host's own work, or null.
 */
export type CatalogEventOrigin = string | null;

/**
 * Projects and chats written or removed. Projects and chats are raw, as the
 * catalog shares them; a client decodes them (`decodeCatalogEntries`).
 */
export interface CatalogChangesEvent {
  kind: "changes";
  projects: Record<string, unknown>[];
  chats: Record<string, unknown>[];
  removedProjectIds: string[];
  removedChatIds: string[];
  origin: CatalogEventOrigin;
}

/** A chat's queued runs changed. */
export interface CatalogQueueEvent {
  kind: "queue";
  chatId: string;
  /** Every chat whose queue changed; absent from older Hosts. */
  chatIds?: string[];
  origin: CatalogEventOrigin;
}

/** A chat's transcript changed: re-read it. */
export interface CatalogTranscriptEvent {
  kind: "transcript";
  chatId: string;
  /** Its length now; absent when messages were merged, not appended. */
  messageCount?: number;
  origin: CatalogEventOrigin;
}

/** A chat's turn started or ended. */
export interface CatalogTurnEvent {
  kind: "turn";
  chatId: string;
  running: boolean;
  /** How it ended, once it has; absent while running. */
  ending?: AgentTurnEnding;
  origin: null;
}

/** A chat started or stopped waiting on a tool approval. */
export interface CatalogApprovalEvent {
  kind: "approval";
  chatId: string;
  awaiting: boolean;
  origin: null;
}

/** Bots written or removed. */
export interface CatalogBotsEvent {
  kind: "bots";
  bots: BotRecord[];
  removedBotIds: string[];
  origin: CatalogEventOrigin;
}

/** A Bot's schedules or runs changed: re-read them. */
export interface CatalogBotSchedulesEvent {
  kind: "botSchedules";
  botId: string;
  origin: CatalogEventOrigin;
}

/** A Bot's notifications changed: re-read them. */
export interface CatalogBotNotificationsEvent {
  kind: "botNotifications";
  botId: string;
  origin: CatalogEventOrigin;
}

/** The Host's settings changed: re-read them. */
export interface CatalogHostSettingsEvent {
  kind: "hostSettings";
  origin: CatalogEventOrigin;
}

export type CatalogEvent =
  | CatalogChangesEvent
  | CatalogQueueEvent
  | CatalogTranscriptEvent
  | CatalogTurnEvent
  | CatalogApprovalEvent
  | CatalogBotsEvent
  | CatalogBotSchedulesEvent
  | CatalogBotNotificationsEvent
  | CatalogHostSettingsEvent;

export type CatalogEventKind = CatalogEvent["kind"];
