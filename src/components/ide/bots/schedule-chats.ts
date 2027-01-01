import type { Schedule } from "@dream/protocol/types/schedules.js";
import type { ChatConfig } from "@/types/ide";

/**
 * A bot's chats by the schedule that started them, and the others: those the
 * user started, and those whose schedule is deleted. A subagent's chat goes
 * with the chat that started it. Until `schedules` is read (null), a
 * schedule's chats are in neither.
 */
export const groupScheduleChats = (
  chats: ChatConfig[],
  schedules: Pick<Schedule, "id">[] | null,
) => {
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  const kept = new Set(schedules?.map(({ id }) => id));
  const bySchedule = new Map<string, ChatConfig[]>();
  const others: ChatConfig[] = [];
  for (const chat of chats) {
    let root = chat;
    const passed = new Set<string>();
    while (!root.schedule && root.delegatedByChatId && !passed.has(root.id)) {
      passed.add(root.id);
      root = byId.get(root.delegatedByChatId) ?? root;
    }
    const id = root.schedule?.id;
    if (!id || (schedules && !kept.has(id))) others.push(chat);
    else if (schedules)
      bySchedule.set(id, [...(bySchedule.get(id) ?? []), chat]);
  }
  return { bySchedule, others };
};
