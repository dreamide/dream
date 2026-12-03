// Standalone chats (GLOSSARY.md, Standalone chat): creating one, with its
// chat folder made on its Host, and showing one. At most one standalone
// project is open; showing another closes it the way closing a tab does,
// terminals included. A Bot's Project is shown the same way, one at a time,
// apart from the standalone chat's.
import { apiClient } from "@/lib/api-client";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { ProjectConfig } from "@/types/ide";
import { getProjectHostId } from "../../../../electron/shared/persisted-state-codec.js";
import { chatTurnOutcomes } from "../chat-turn-outcome";
import { createHostReach, type HostReach } from "./host-reach";
import type {
  IdeStoreGet,
  IdeStoreSet,
  StoreActionDependencies,
} from "./ide-store-types";
import { commitWorkspaceRemoval } from "./project-runtime-state";
import {
  createTerminalSessionOwner,
  type TerminalSessionOwner,
} from "./terminal-actions";
import * as workspace from "./workspace-document";

/** The standalone chat actions in the store (`IdeState`). */
export interface StandaloneChatActions {
  /**
   * Starts a standalone chat on a Host (the local one by default): shows
   * that Host's empty one again, or creates a chat folder there and a
   * standalone project for it. Not `ok` when the Host could not be reached
   * (`error` null) or refused the folder (`error` as the API threw it).
   */
  createStandaloneChat: (options?: {
    hostId?: string;
  }) => Promise<
    | { ok: true; chatId: string | null; projectId: string }
    | { ok: false; error: unknown }
  >;
  /**
   * Turns a standalone chat's project into an ordinary one where its folder
   * is, named after the chat, and shows it as its own tab. Its other chats
   * go with it. False when the chat is not a standalone chat.
   */
  promoteStandaloneChat: (chatId: string) => boolean;
  /**
   * Shows a Bot's Project, reaching its Host first, and closes any other
   * Bot's. False when the Host could not be reached or this window does not
   * know the Project.
   */
  showBot: (projectId: string) => Promise<boolean>;
}

export const createStandaloneChatActions = (
  set: IdeStoreSet,
  get: IdeStoreGet,
  {
    api = apiClient,
    reach = createHostReach(get),
    terminals = createTerminalSessionOwner(set, get),
  }: StoreActionDependencies & {
    reach?: Pick<HostReach, "reach">;
    terminals?: Pick<TerminalSessionOwner, "dropProject">;
  } = {},
): StandaloneChatActions => {
  /** A Host other than this machine is connected and loaded first. */
  const reachHost = (hostId: string) => reach.reach(hostId);

  /** Closes the other open standalone project, then shows this one. */
  const show = (
    path: string,
    hostId: string,
    create?: (project: ProjectConfig) => ProjectConfig,
  ) => {
    const state = get();
    const removal = workspace.showStandaloneProject(
      state,
      state.settings,
      path,
      {
        create,
        hostId,
      },
    );
    void commitWorkspaceRemoval(set, terminals, removal);
    return { chatId: removal.chatId, projectId: removal.projectId };
  };

  return {
    createStandaloneChat: async (options) => {
      const hostId = options?.hostId ?? LOCAL_HOST_ID;
      if (!(await reachHost(hostId))) {
        return { error: null, ok: false };
      }

      const draft = workspace.findStandaloneDraft(get(), hostId);
      if (draft) {
        return { ok: true, ...show(draft.path, hostId) };
      }

      const projectId = crypto.randomUUID();
      let folder: { path: string };
      try {
        folder = await api.createChatFolder({ projectId }, { hostId });
      } catch (error) {
        return { error, ok: false };
      }
      const createdAt = new Date().toISOString();
      return {
        ok: true,
        ...show(folder.path, hostId, (project) => ({
          ...project,
          id: projectId,
          standalone: { createdAt, kind: "chat" },
        })),
      };
    },

    promoteStandaloneChat: (chatId) => {
      const state = get();
      const promoted = workspace.promoteStandaloneChat(
        state,
        state.settings,
        chatId,
      );
      if (promoted.doc === state) return false;
      set(promoted.doc);
      if (promoted.chatId) chatTurnOutcomes.seen([promoted.chatId]);
      return true;
    },

    showBot: async (projectId) => {
      const { closedProjects, projects } = get();
      const before = [...projects, ...closedProjects].find(
        (project) => project.id === projectId,
      );
      if (!before) return false;
      if (!(await reachHost(getProjectHostId(before)))) return false;
      const state = get();
      const removal = workspace.showBotProject(
        state,
        state.settings,
        projectId,
      );
      if (!removal) return false;
      void commitWorkspaceRemoval(set, terminals, removal);
      return true;
    },
  };
};
