import assert from "node:assert/strict";
import { test } from "vitest";
import type { ChatConfig } from "@/types/ide";
import type { ChatActivityState } from "../chat-activity";
import { botStatusOf } from "./bot-status";

const chat = (id: string, projectId = "project-1") =>
  ({ deletedAt: null, id, projectId }) as ChatConfig;

const idleActivity = {
  awaitingAnswerChatIds: {},
  hostAwaitingApprovalChatIds: {},
  hostRunningChatIds: {},
  sendingChatIds: {},
  streamingChatIds: {},
} as unknown as ChatActivityState;

const bot = { hostId: "local", projectId: "project-1" };

test("a Bot is away, waiting, working, failed or idle across its chats", () => {
  const chats = [chat("home"), chat("run"), chat("other", "project-2")];
  const base = {
    activity: idleActivity,
    chats,
    hostReady: true,
    turns: {},
  };

  assert.equal(botStatusOf(bot, { ...base, hostReady: false }), "away");
  assert.equal(botStatusOf(bot, base), "idle");
  assert.equal(
    botStatusOf(bot, {
      ...base,
      activity: { ...idleActivity, streamingChatIds: { run: true } },
    }),
    "working",
  );
  assert.equal(
    botStatusOf(bot, {
      ...base,
      activity: {
        ...idleActivity,
        hostAwaitingApprovalChatIds: { home: "local" },
        streamingChatIds: { run: true },
      },
    }),
    "waiting",
  );
  // Only its most recent turn decides failure, and only its own chats count.
  const failed = { detail: "", status: "failed" as const, updatedAt: 1 };
  const finished = { detail: "", status: "finished" as const, updatedAt: 2 };
  assert.equal(
    botStatusOf(bot, { ...base, turns: { home: failed } }),
    "failed",
  );
  assert.equal(
    botStatusOf(bot, { ...base, turns: { home: failed, run: finished } }),
    "idle",
  );
  assert.equal(
    botStatusOf(bot, {
      ...base,
      turns: { other: { ...failed, updatedAt: 3 }, run: finished },
    }),
    "idle",
  );
});
