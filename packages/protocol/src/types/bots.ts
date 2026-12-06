// Bots, their schedules, runs and notifications.

import type { ModelSpeed, ReasoningEffort } from "../model-selection.js";
import type { AiProvider } from "../provider-capabilities.js";
import type { McpServerConfig } from "./mcp-servers.js";

/**
 * What a Bot told its user (packages/host/src/host/bot-notification-store.js): a
 * message it sent, or a run of its that failed or waits on an approval.
 */
export interface BotNotification {
  id: string;
  botId: string;
  /** The Bot run it is about, if any. */
  runId: string | null;
  /** The chat it opens, if it still exists. */
  chatId: string | null;
  kind: "message" | "failed" | "approval";
  /** The message's headline; for a run, what the run was asked. */
  title: string;
  /** The message's details; for a failed run, why. */
  body: string;
  urgency: "low" | "normal" | "high";
  createdAt: string;
  readAt: string | null;
}

/**
 * A Bot as its Host's catalog shares it (GLOSSARY.md, Bot). Its Project is
 * the standalone project of kind `bot` named by `projectId`.
 */
export interface BotRecord {
  id: string;
  projectId: string;
  homeChatId: string;
  name: string;
  avatar: { color?: string; emoji?: string; image?: string };
  provider: AiProvider;
  model: string;
  modelSpeed: ModelSpeed;
  reasoningEffort: ReasoningEffort | null;
  permissionLimit: BotPermissionLimit;
  mcpServers: BotMcpServer[];
  createdAt: string;
  updatedAt: string;
}

/** One time a Bot worked on its own, or was due to and did not. */
export interface BotRun {
  id: string;
  botId: string;
  scheduleId: string | null;
  chatId: string | null;
  runId: string | null;
  trigger: "schedule" | "manual";
  scheduledFor: string | null;
  firedAt: string;
  status: string;
  reason: string | null;
  notified: boolean;
  pinned: boolean;
  /** What it was asked: its chat's title, or its schedule's prompt. */
  title: string | null;
  /** When its Chat run ended, once it has. */
  finishedAt: string | null;
}

/** When a Bot works on its own (packages/host/src/host/bot-scheduler.js). */
export interface BotSchedule {
  id: string;
  botId: string;
  kind: BotScheduleKind;
  /** A cron expression, minutes for an interval, or an ISO time. */
  spec: string;
  timezone: string;
  prompt: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  missedPolicy: "run-once" | "skip";
  createdBy: "user" | "bot";
  createdAt: string;
  updatedAt: string;
}

/** How far a Bot's turns may act without asking, at most. */
export type BotPermissionLimit = "ask" | "auto-accept-edits" | "full-access";

/** A Bot's MCP server as clients see it: its secrets' names, not values. */
export interface BotMcpServer extends McpServerConfig {
  envKeys: string[];
  headerKeys: string[];
}

export type BotScheduleKind = "cron" | "interval" | "once";
