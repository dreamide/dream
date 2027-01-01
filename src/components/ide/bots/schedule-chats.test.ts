import type { ChatSchedule } from "@dream/protocol/types/schedules.js";
import { expect, test } from "vitest";
import type { ChatConfig } from "@/types/ide";
import { groupScheduleChats } from "./schedule-chats";

const chat = (id: string, fields: Partial<ChatConfig> = {}) =>
  ({ id, ...fields }) as ChatConfig;
const from = (id: string) => ({ schedule: { id } as ChatSchedule });

const chats = [
  chat("own"),
  chat("daily-1", from("daily")),
  chat("task", { delegatedByChatId: "daily-1" }),
  chat("nested", { delegatedByChatId: "task" }),
  chat("old", from("deleted")),
  chat("own-task", { delegatedByChatId: "own" }),
];
const ids = (list: ChatConfig[] | undefined) => list?.map(({ id }) => id);

test("a schedule has the chats it started, with their subagents' chats", () => {
  const { bySchedule, others } = groupScheduleChats(chats, [{ id: "daily" }]);
  expect(ids(bySchedule.get("daily"))).toEqual(["daily-1", "task", "nested"]);
  expect(ids(others)).toEqual(["own", "old", "own-task"]);
});

test("a schedule's chats wait until the schedules are read", () => {
  const { bySchedule, others } = groupScheduleChats(chats, null);
  expect(bySchedule.size).toBe(0);
  expect(ids(others)).toEqual(["own", "own-task"]);
});
