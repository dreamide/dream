// The Chats view's side of standalone chats (GLOSSARY.md, Standalone chat):
// which chats it lists, what switching to it shows, and starting one from
// any entry point. The store's standalone chat actions do the work.
import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { toast } from "sonner";
import { getApiErrorMessage } from "@/lib/api-client";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { byPinnedThenRecent } from "./ide-state";
import { useIdeStore } from "./ide-store";
import {
  isStandaloneChatProject,
  shownStandaloneChatProject,
} from "./project-kind";

/** Every standalone project (optionally scoped to `hostId`), open or closed, by id. */
export const standaloneProjectsById = (
  projects: ProjectConfig[],
  closedProjects: ProjectConfig[],
  hostId?: string,
) =>
  new Map(
    [...projects, ...closedProjects]
      .filter(
        (project) =>
          isStandaloneChatProject(project) &&
          (!hostId || getProjectHostId(project) === hostId),
      )
      .map((project) => [project.id, project]),
  );

/**
 * The standalone chats the Chats view lists, on every Host: live ones that
 * have messages (or are pinned), pinned first, then the most recent.
 */
export const listStandaloneChats = (
  chats: ChatConfig[],
  standaloneProjects: Map<string, ProjectConfig>,
) =>
  chats
    .filter(
      (chat) =>
        standaloneProjects.has(chat.projectId) &&
        chat.deletedAt === null &&
        (chat.messageCount > 0 || chat.pinned),
    )
    .sort(byPinnedThenRecent);

/** Starts a standalone chat on a Host, with a toast when it cannot. */
export const useStartStandaloneChat = () => {
  const t = useTranslations("projects");
  return useCallback(
    async (hostId?: string, fromChatId?: string) => {
      const result = await useIdeStore
        .getState()
        .createStandaloneChat({ hostId, fromChatId });
      // An unreachable Host has already said so.
      if (!result.ok && result.error !== null) {
        toast.error(getApiErrorMessage(result.error, t("unableToStartChat")));
      }
      return result.ok;
    },
    [t],
  );
};

/**
 * What switching to the Chats view shows: the shown standalone chat on the
 * active machine, else its most recent standalone chat, else a new one on it.
 */
export const useOpenChatsView = () => {
  const startChat = useStartStandaloneChat();
  return useCallback(async () => {
    const state = useIdeStore.getState();
    const hostId = state.activeHostId;
    const open = shownStandaloneChatProject(
      state.projects,
      state.activeProjectId,
      hostId,
    );
    if (open) {
      state.setActiveProjectId(open.id);
      return;
    }
    const [latest] = listStandaloneChats(
      state.chats,
      standaloneProjectsById(state.projects, state.closedProjects, hostId),
    );
    if (latest && (await state.revealChat(latest.id, "standalone"))) return;
    await startChat(hostId);
  }, [startChat]);
};
