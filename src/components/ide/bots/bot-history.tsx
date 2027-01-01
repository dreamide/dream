import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ProjectConfig } from "@/types/ide";
import { ChatHistoryList } from "../chat-history-list";
import { byPinnedThenRecent } from "../ide-state";
import { useIdeStore } from "../ide-store";
import { ProjectChatRow } from "../project-chat-row";
import { groupScheduleChats } from "./schedule-chats";
import { useSchedulesStore } from "./schedules-store";

/** Scheduled runs belong to the right panel until their schedule is deleted. */
export function useBotHistory(project: ProjectConfig) {
  const schedules = useSchedulesStore((s) => s.byProject[project.id] ?? null);
  const chats = useIdeStore(
    useShallow((s) =>
      s.chats.filter(
        (chat) => chat.deletedAt === null && chat.projectId === project.id,
      ),
    ),
  );
  const activeChatId = useIdeStore(
    (s) =>
      (s.projects.find((item) => item.id === project.id) ?? project).ui
        .activeChatId,
  );
  const { bySchedule, others } = useMemo(
    () => groupScheduleChats(chats, schedules),
    [chats, schedules],
  );
  return { activeChatId, bySchedule, chats, others, schedules };
}

export function BotHistory({ project }: { project: ProjectConfig }) {
  const { activeChatId, others } = useBotHistory(project);
  return (
    <div className="my-1 ms-4 border-s ps-2 empty:hidden">
      <ChatHistoryList
        activeChatId={activeChatId}
        chats={others.toSorted(byPinnedThenRecent)}
        emptyLabel={null}
        query=""
        renderChat={(chat, options) => (
          <ProjectChatRow {...options} chat={chat} project={project} />
        )}
      />
    </div>
  );
}
