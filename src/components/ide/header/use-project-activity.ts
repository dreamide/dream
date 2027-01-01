import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  chatIdsWaitingOnUser,
  projectIdsWithRunningChats,
  selectChatActivity,
} from "../chat-activity";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { useIdeStore } from "../ide-store";
import {
  getAwaitingAnswerProjectIds,
  type ProjectActivity,
} from "./project-tab-status";

/**
 * Chat activity per Project, for the project tabs and the view switcher:
 * running and waiting, here or on the host, whether or not this window
 * follows the turn (chat-activity.ts).
 */
export const useProjectActivity = (): ProjectActivity => {
  const activity = useIdeStore(useShallow(selectChatActivity));
  const chats = useIdeStore((s) => s.chats);
  const unreadChatIds = useChatTurnOutcomes((s) => s.unread);
  const running = useMemo(
    () => projectIdsWithRunningChats(activity, chats),
    [activity, chats],
  );
  const completed = useMemo(
    () =>
      new Set(
        chats
          .filter(
            (chat) =>
              chat.deletedAt === null &&
              (unreadChatIds[chat.id] || chat.schedule?.unread),
          )
          .map((chat) => chat.projectId),
      ),
    [chats, unreadChatIds],
  );
  const awaitingAnswer = useMemo(
    () =>
      getAwaitingAnswerProjectIds({
        chats,
        awaitingAnswerChatIds: chatIdsWaitingOnUser(activity),
        streamingProjectIds: running,
      }),
    [activity, chats, running],
  );
  return useMemo(
    () => ({ awaitingAnswer, completed, running }),
    [awaitingAnswer, completed, running],
  );
};
