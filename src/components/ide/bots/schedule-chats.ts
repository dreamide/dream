import type { Schedule } from "@dream/protocol/types/schedules.js";
import type { ChatConfig } from "@/types/ide";

/** Group runs under their schedules in the right panel, including subagent chats. */
export const groupScheduleChats = (
  chats: ChatConfig[],
  schedules: Pick<Schedule, "id">[] | null,
) => {
  const bySchedule = new Map<string, ChatConfig[]>();
  if (!schedules?.length) return bySchedule;
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  const kept = new Set(schedules.map(({ id }) => id));
  for (const chat of chats) {
    let root = chat;
    const passed = new Set<string>();
    while (!root.schedule && root.delegatedByChatId && !passed.has(root.id)) {
      passed.add(root.id);
      root = byId.get(root.delegatedByChatId) ?? root;
    }
    const id = root.schedule?.id;
    if (!id || !kept.has(id)) continue;
    const runs = bySchedule.get(id);
    if (runs) runs.push(chat);
    else bySchedule.set(id, [chat]);
  }
  return bySchedule;
};
