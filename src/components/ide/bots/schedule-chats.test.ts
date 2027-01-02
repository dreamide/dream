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
  const bySchedule = groupScheduleChats(chats, [{ id: "daily" }]);
  expect(ids(bySchedule.get("daily"))).toEqual(["daily-1", "task", "nested"]);
  expect([...bySchedule.keys()]).toEqual(["daily"]);
});

test("the panel waits until the schedules are read to group chats", () => {
  const bySchedule = groupScheduleChats(chats, null);
  expect(bySchedule.size).toBe(0);
});
