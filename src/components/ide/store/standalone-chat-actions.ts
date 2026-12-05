// Standalone chats (GLOSSARY.md, Standalone chat): creating one, with its
// chat folder made on its Host, and showing one. Showing one closes the
// other open standalone chats the way closing a tab does, terminals
// included, except busy ones, which keep working unshown. A Bot's Project
// is shown the same way, apart from the standalone chats. Converting one
// into a Project moves its chat folder to a folder the user names.
import { apiClient } from "@/lib/api-client";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { ProjectConfig } from "@/types/ide";
import { getProjectHostId } from "../../../../electron/shared/persisted-state-codec.js";
import { chatDrafts } from "../chat/chat-drafts";
import {
  type ChatActivityState,
  isChatRunning,
  isChatWaitingOnUser,
} from "../chat-activity";
import { chatTurnOutcomes } from "../chat-turn-outcome";
import { isStandaloneChatProject } from "../project-kind";
import { createHostReach, type HostReach } from "./host-reach";
import type {
  IdeState,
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

/**
 * The open standalone projects, chats' and Bots', that are busy: a chat of
 * theirs runs a turn or waits on its user, here or on the host, or a shell
 * of theirs is still running. Showing another of their kind leaves them
 * open.
 */
export const busyStandaloneProjectIds = (
  state: ChatActivityState &
    Pick<
      IdeState,
      "chats" | "projects" | "projectTerminalSessionIds" | "terminalStatus"
    >,
): Set<string> => {
  const open = new Set(
    state.projects
      .filter((project) => project.standalone)
      .map((project) => project.id),
  );
  const busy = new Set<string>();
  for (const projectId of open) {
    // A session with no status yet is still starting.
    const sessions = state.projectTerminalSessionIds[projectId] ?? [];
    if (sessions.some((id) => state.terminalStatus[id] !== "stopped")) {
      busy.add(projectId);
    }
  }
  for (const chat of state.chats) {
    if (
      open.has(chat.projectId) &&
      chat.deletedAt === null &&
      (isChatRunning(state, chat.id) || isChatWaitingOnUser(state, chat.id))
    ) {
      busy.add(chat.projectId);
    }
  }
  return busy;
};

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
    /** The empty chat whose composer is choosing a different host. */
    fromChatId?: string;
  }) => Promise<
    | { ok: true; chatId: string | null; projectId: string }
    | { ok: false; error: unknown }
  >;
  /**
   * Turns a standalone chat's project into an ordinary one: its Host moves
   * the chat folder to `destination` (a new folder there) and re-points the
   * Project, which then opens as its own tab, named after the folder, with
   * this chat shown. Its other chats go with it. Refused while one of them
   * works or a shell of theirs runs (`busy`); a refusal or failure leaves
   * the chat and its folder as they were.
   */
  convertStandaloneChat: (
    chatId: string,
    destination: string,
  ) => Promise<
    | { ok: true }
    | { ok: false; reason: "busy" | "unreachable" | "not-standalone" }
    | { ok: false; reason: "failed"; error: unknown }
  >;
  /**
   * Shows a Bot's Project, reaching its Host first, and closes the other
   * Bots' that are idle. False when the Host could not be reached or this window does not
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
    fromChatId?: string,
    create?: (project: ProjectConfig) => ProjectConfig,
  ) => {
    const state = get();
    const source = fromChatId
      ? state.chats.find((chat) => chat.id === fromChatId)
      : null;
    if (
      fromChatId &&
      (!source ||
        source.deletedAt ||
        source.messageCount ||
        source.branchedFrom ||
        state.messagesByChatId[fromChatId]?.length ||
        state.sendingChatIds[fromChatId] ||
        isChatRunning(state, fromChatId) ||
        !state.projects.some(
          (project) =>
            project.id === state.activeProjectId &&
            isStandaloneChatProject(project) &&
            project.ui.activeChatId === fromChatId,
        ))
    )
      return { ok: false, error: null } as const;
    const removal = workspace.showStandaloneProject(
      state,
      state.settings,
      path,
      {
        create,
        hostId,
        keepOpen: busyStandaloneProjectIds(state),
      },
    );
    if (source && removal.chatId && source.id !== removal.chatId) {
      chatDrafts.moveToHost(source.id, removal.chatId);
      removal.doc.chats = removal.doc.chats.map((chat) =>
        chat.id === removal.chatId
          ? {
              ...chat,
              model: source.model,
              provider: source.provider,
              modelSpeed: source.modelSpeed,
              reasoningEffort: source.reasoningEffort,
              permissionMode: source.permissionMode,
            }
          : chat,
      );
    }
    void commitWorkspaceRemoval(set, terminals, removal);
    return {
      ok: true,
      chatId: removal.chatId,
      projectId: removal.projectId,
    } as const;
  };

  return {
    createStandaloneChat: async (options) => {
      const hostId = options?.hostId ?? LOCAL_HOST_ID;
      if (!(await reachHost(hostId))) {
        return { error: null, ok: false };
      }

      const state = get();
      const draft = workspace.findStandaloneDraft(
        state,
        hostId,
        ({ id }) =>
          !options?.fromChatId ||
          (!chatDrafts.get(id).text &&
            !chatDrafts.get(id).references.length &&
            !chatDrafts.files(id).length &&
            !state.sendingChatIds[id] &&
            !isChatRunning(state, id)),
      );
      if (draft) {
        return show(draft.path, hostId, options?.fromChatId);
      }

      const projectId = crypto.randomUUID();
      let folder: { path: string };
      try {
        folder = await api.createChatFolder({ projectId }, { hostId });
      } catch (error) {
        return { error, ok: false };
      }
      const createdAt = new Date().toISOString();
      return show(folder.path, hostId, options?.fromChatId, (project) => ({
        ...project,
        id: projectId,
        standalone: { createdAt, kind: "chat" },
      }));
    },

    convertStandaloneChat: async (chatId, destination) => {
      const projectOf = () => {
        const state = get();
        const chat = state.chats.find((item) => item.id === chatId);
        const project = [...state.projects, ...state.closedProjects].find(
          (item) => item.id === chat?.projectId,
        );
        return isStandaloneChatProject(project) ? project : null;
      };
      const before = projectOf();
      if (!before) return { ok: false, reason: "not-standalone" };
      const hostId = getProjectHostId(before);
      if (!(await reachHost(hostId)))
        return { ok: false, reason: "unreachable" };
      const project = projectOf();
      if (!project) return { ok: false, reason: "not-standalone" };
      // Its Host refuses a running turn too; a shell only this window knows.
      const state = get();
      const sessions = state.projectTerminalSessionIds[project.id] ?? [];
      if (
        sessions.some((id) => state.terminalStatus[id] !== "stopped") ||
        state.chats.some(
          (chat) =>
            chat.projectId === project.id &&
            chat.deletedAt === null &&
            (isChatRunning(state, chat.id) ||
              isChatWaitingOnUser(state, chat.id)),
        )
      ) {
        return { ok: false, reason: "busy" };
      }

      let moved: { path: string; project: { name?: unknown } };
      try {
        moved = await api.convertChatFolder(
          { destination, projectId: project.id },
          { hostId },
        );
      } catch (error) {
        return { ok: false, reason: "failed", error };
      }
      // The stopped shells started in the old folder.
      void terminals.dropProject(project.id);
      const latest = get();
      const promoted = workspace.promoteStandaloneChat(
        latest,
        latest.settings,
        chatId,
        {
          name:
            typeof moved.project.name === "string"
              ? moved.project.name
              : project.name,
          path: moved.path,
        },
      );
      if (promoted.doc !== latest) set(promoted.doc);
      if (promoted.chatId) chatTurnOutcomes.seen([promoted.chatId]);
      return { ok: true };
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
        busyStandaloneProjectIds(state),
      );
      if (!removal) return false;
      void commitWorkspaceRemoval(set, terminals, removal);
      return true;
    },
  };
};
