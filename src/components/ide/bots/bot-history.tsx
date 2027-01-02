import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ProjectConfig } from "@/types/ide";
import { ChatHistoryList } from "../chat-history-list";
import { byPinnedThenRecent, getChatsForProject } from "../ide-state";
import { useIdeStore } from "../ide-store";
import { ProjectChatRow } from "../project-chat-row";
import { groupScheduleChats } from "./schedule-chats";
import { useSchedulesStore } from "./schedules-store";

function useBotChats(project: ProjectConfig) {
  const chats = useIdeStore(
    useShallow((s) => getChatsForProject(s.chats, project.id)),
  );
  const activeChatId = useIdeStore(
    (s) =>
      (s.projects.find((item) => item.id === project.id) ?? project).ui
        .activeChatId,
  );
  return { activeChatId, chats };
}

export function useBotHistory(project: ProjectConfig) {
  const { activeChatId, chats } = useBotChats(project);
  const schedules = useSchedulesStore((s) => s.byProject[project.id] ?? null);
  const bySchedule = useMemo(
    () => groupScheduleChats(chats, schedules),
    [chats, schedules],
  );
  return { activeChatId, bySchedule, chats, schedules };
}

export function BotHistory({ project }: { project: ProjectConfig }) {
  const { activeChatId, chats } = useBotChats(project);
  return (
    <div className="my-1 ms-4 border-s ps-2 empty:hidden">
      <ChatHistoryList
        activeChatId={activeChatId}
        chats={chats.toSorted(byPinnedThenRecent)}
        emptyLabel={null}
        query=""
        renderChat={(chat, options) => (
          <ProjectChatRow {...options} chat={chat} project={project} />
        )}
      />
    </div>
  );
}
