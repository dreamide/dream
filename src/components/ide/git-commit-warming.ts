import { getDefaultGitGenerationModelSelection } from "@/lib/ide-defaults";
import { warmProjectCommitMessage } from "./git-generated-text";
import { useIdeStore } from "./ide-store";

/**
 * Generates the commit message of each project whose last running turn has
 * just ended, so the Changes tab finds it ready. The host's running set is
 * the one signal every turn end reaches, whether this window followed the
 * turn's stream or not, and whenever its end arrives.
 */
export const watchCommitMessageWarming = () =>
  useIdeStore.subscribe((state, previous) => {
    if (state.hostRunningChatIds === previous.hostRunningChatIds) return;
    const endedProjectIds = new Set<string>();
    for (const chatId of Object.keys(previous.hostRunningChatIds)) {
      if (state.hostRunningChatIds[chatId]) continue;
      const projectId = state.chats.find(
        (chat) => chat.id === chatId,
      )?.projectId;
      if (projectId) endedProjectIds.add(projectId);
    }
    for (const projectId of endedProjectIds) {
      const project = state.projects.find((entry) => entry.id === projectId);
      if (
        !project ||
        state.chats.some(
          (chat) =>
            chat.projectId === projectId && state.hostRunningChatIds[chat.id],
        )
      )
        continue;
      void warmProjectCommitMessage({
        ...getDefaultGitGenerationModelSelection(state.settings),
        projectPath: project.path,
      });
    }
  });
