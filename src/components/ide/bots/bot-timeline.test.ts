import { describe, expect, test } from "vitest";
import type { ChatConfig } from "@/types/ide";
import { botTimeline, dayLabel } from "./bot-timeline";

const chat = (id: string, fields: Partial<ChatConfig> = {}) =>
  ({
    createdAt: "2026-06-01T08:00:00.000Z",
    deletedAt: null,
    id,
    messageCount: 1,
    pinned: false,
    projectId: "bot",
    updatedAt: "2026-06-01T08:00:00.000Z",
    ...fields,
  }) as ChatConfig;

const startedAt = (time: string) =>
  ({ startedAt: time }) as ChatConfig["schedule"];

const ids = (chats: ChatConfig[]) => chats.map(({ id }) => id);

describe("botTimeline", () => {
  const bots = new Set(["bot", "other"]);

  test("lists the bots' chats newest first, a scheduled one by its start", () => {
    const { chats } = botTimeline(
      [
        chat("old"),
        // Replied to since; it stays where its result came.
        chat("scheduled", {
          messageCount: 0,
          schedule: startedAt("2026-06-02T08:00:00.000Z"),
          updatedAt: "2026-06-09T08:00:00.000Z",
        }),
        chat("new", {
          projectId: "other",
          updatedAt: "2026-06-03T08:00:00.000Z",
        }),
        chat("pinned", { pinned: true }),
      ],
      bots,
    );
    expect(ids(chats)).toEqual(["pinned", "new", "scheduled", "old"]);
  });

  test("leaves out drafts, deleted chats and other Projects' chats", () => {
    const { chats } = botTimeline(
      [
        chat("draft", { messageCount: 0 }),
        chat("deleted", { deletedAt: "2026-06-02T08:00:00.000Z" }),
        chat("elsewhere", { projectId: "folder" }),
        chat("kept"),
      ],
      bots,
    );
    expect(ids(chats)).toEqual(["kept"]);
  });

  test("keeps a subagent's chat with the chat that started it", () => {
    const all = [
      chat("first", { updatedAt: "2026-06-03T08:00:00.000Z" }),
      chat("first-task", { delegatedByChatId: "first", messageCount: 0 }),
      chat("second"),
      chat("second-task", { delegatedByChatId: "second" }),
      chat("orphan-task", {
        delegatedByChatId: "gone",
        updatedAt: "2026-05-01T08:00:00.000Z",
      }),
    ];
    const limited = botTimeline(all, bots, 1);
    expect(ids(limited.chats)).toEqual(["first", "first-task"]);
    expect(limited.more).toBe(true);
    const everything = botTimeline(all, bots);
    expect(ids(everything.chats)).toContain("orphan-task");
    expect(everything.more).toBe(false);
  });

  test("survives chats that name each other as their starter", () => {
    const loop = [
      chat("a", { delegatedByChatId: "b" }),
      chat("b", { delegatedByChatId: "a" }),
    ];
    expect(() => botTimeline(loop, bots)).not.toThrow();
  });
});

test("dayLabel names the last two days and dates the others", () => {
  const now = new Date(2026, 5, 10, 9);
  const label = (...date: [number, number, number, number]) =>
    dayLabel(new Date(...date).toISOString(), "en", now);
  expect(label(2026, 5, 10, 0)).toBe("Today");
  expect(label(2026, 5, 9, 23)).toBe("Yesterday");
  expect(label(2026, 5, 8, 12)).toBe("Monday, June 8");
  expect(label(2025, 11, 31, 12)).toBe("Wednesday, December 31, 2025");
});
