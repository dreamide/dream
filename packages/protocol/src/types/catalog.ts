// The Host catalog: Projects, chats, transcripts, queues and search.

import type { AiProvider } from "../provider-capabilities.js";
import type { BotRecord } from "./bots.js";
import type { HostDescriptor } from "./host.js";

/** The host catalog, raw: decode it (merged with the workspace) to use it. */
export interface CatalogResponse {
  projects: Record<string, unknown>[];
  chats: Record<string, unknown>[];
  /** Whose catalog this is; absent from hosts older than identities. */
  host?: HostDescriptor;
  /** Chats with a turn running on the host now. */
  runningChatIds?: string[];
  /** Chats whose turn waits on a tool approval now. */
  awaitingApprovalChatIds?: string[];
  /** The host's Bots; absent from hosts older than Bots. */
  bots?: BotRecord[];
}

export interface CatalogChangesResponse {
  projectIds: string[];
  chatIds: string[];
  removedProjectIds: string[];
  removedChatIds: string[];
  /** Projects refused because another project already has that path. */
  conflicts: { id: string; existingId: string; path: string }[];
  /**
   * Projects and chats whose App data (`metadata.app`) was refused for
   * exceeding its limit; the rest of each row was applied. Absent from hosts
   * without the `project-kinds` capability.
   */
  appDataRefused?: string[];
  /** Projects refused for a kind that is not a Project kind. */
  invalidKinds?: string[];
}

/** One chat whose transcript matched a search, with its latest match. */
export interface CatalogSearchResult {
  chatId: string;
  /** How many of the chat's messages match. */
  matchCount: number;
  messageId: string | null;
  role: string;
  snippet: { before: string; match: string; after: string };
}

export interface CatalogSearchResponse {
  results: CatalogSearchResult[];
  /** The search stopped early; older matches may be missing. */
  truncated: boolean;
}

/**
 * A page of a chat's transcript. Its messages are the AI SDK's UI messages
 * (`UIMessage` from `ai`), which a client names as `Message`.
 */
export interface TranscriptPage<Message = unknown> {
  messages: Message[];
  total: number;
  startIndex: number;
  before: string | null;
}

export interface ChatRunSummary {
  id: string;
  chatId: string;
  status:
    | "queued"
    | "running"
    | "waiting"
    | "completed"
    | "interrupted"
    | "failed"
    | "cancelled";
  text: string;
  provider: string;
  model: string;
  error: string | null;
}

export interface ChatQueueResponse {
  paused: boolean;
  runs: ChatRunSummary[];
  delegatedTasks?: {
    id: string;
    title: string;
    model?: string;
    prompt?: string;
    error?: string | null;
    status: ChatRunSummary["status"];
  }[];
}

export interface ToolApprovalResolution {
  handled: boolean;
  provider?: AiProvider;
  status: string;
}
