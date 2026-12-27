import {
  chatsByProjectOf,
  decodeCatalogEntries,
  ensureActiveChatForProject,
  projectDirectoryKey,
  sanitizeProjectUiForChats,
} from "@dream/desktop-shared/persisted-state-codec.js";
import {
  getProjectHostId,
  LOCAL_HOST_ID,
} from "@dream/protocol/catalog-entries.js";
import { isDeepEqualData, type UIMessage } from "ai";
import { createDefaultChatConfig } from "@/lib/ide-defaults";
import type {
  AppSettings,
  ChatConfig,
  ProjectConfig,
  ProjectUiState,
} from "@/types/ide";
import {
  isOrdinaryProject,
  isProjectOnHost,
  isStandaloneChatProject,
  shownStandaloneChatProject,
} from "../project-kind";
import { type RemoteSettings, settingsForHost } from "./host-preferences";

export interface WorkspaceDocument {
  /** Provided by the live store for new chats. Never written to the workspace. */
  remoteSettings?: Record<string, RemoteSettings>;
  /** Which Host the Machine switcher currently scopes tabs and sidebars to. */
  activeHostId: string;
  activeProjectId: string | null;
  chats: ChatConfig[];
  closedProjects: ProjectConfig[];
  /**
   * Per project, the empty chat `addChat` reuses instead of creating another
   * one. Registered when a default chat is created, cleared once it has
   * messages or is deleted.
   */
  draftChatIdByProject: Record<string, string | null>;
  /** Last active Project remembered for each Host (null for new-project view). */
  lastActiveProjectIdByHost: Record<string, string | null>;
  messagesByChatId: Record<string, UIMessage[]>;
  projects: ProjectConfig[];
}

/** A chat with its transcript, as seeded into a project by a branch. */
export interface SeededChat {
  chat: ChatConfig;
  messages: UIMessage[];
}

/**
 * The result of an operation that can take projects or chats out of the
 * document: the next document, and every project and chat that left it, so
 * the store drops what it keeps for them outside the document.
 */
export interface WorkspaceRemoval {
  doc: WorkspaceDocument;
  closedProjectIds: string[];
  removedChatIds: string[];
  removedProjectIds: string[];
}

/** Host catalog changes made elsewhere, as raw rows. */
export interface CatalogChanges {
  chats?: unknown[];
  projects?: unknown[];
  removedChatIds?: string[];
  removedProjectIds?: string[];
}

/** A host's catalog as read from it, as raw rows. */
export interface HostCatalog {
  chats: unknown[];
  projects: unknown[];
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export const defaultsFor = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  hostId: string,
) => settingsForHost({ settings, remoteSettings: doc.remoteSettings }, hostId);

export const isLiveChatOf = (chat: ChatConfig, projectId: string) =>
  chat.projectId === projectId && chat.deletedAt === null;

export const directoryOf = (project: ProjectConfig) =>
  projectDirectoryKey(project.path, getProjectHostId(project));

export const replaceProject = (
  projects: ProjectConfig[],
  project: ProjectConfig,
) => projects.map((item) => (item.id === project.id ? project : item));

export const updateUi = (
  projects: ProjectConfig[],
  projectId: string,
  update: (ui: ProjectUiState) => ProjectUiState,
) => {
  let changed = false;
  const next = projects.map((project) => {
    if (project.id !== projectId) return project;
    const nextUi = update(project.ui);
    if (nextUi === project.ui) return project;
    changed = true;
    return { ...project, ui: nextUi };
  });
  return changed ? next : projects;
};

const sameRecord = (
  left: Record<string, unknown>,
  right: Record<string, unknown>,
) => {
  const leftKeys = Object.keys(left);
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every((key) => left[key] === right[key])
  );
};

/** Whether sanitizing changed anything, so untouched projects keep identity. */
const sameUi = (left: ProjectUiState, right: ProjectUiState) =>
  left.activeChatId === right.activeChatId &&
  left.multiChat === right.multiChat &&
  left.openChatIds.length === right.openChatIds.length &&
  left.openChatIds.every(
    (chatId, index) => right.openChatIds[index] === chatId,
  ) &&
  sameRecord(left.chatColumnWidths, right.chatColumnWidths);

export const allProjectsOf = (doc: WorkspaceDocument) => [
  ...doc.projects,
  ...doc.closedProjects,
];

/** Authentication merged two connection ids; retain every tab, chat and draft. */
export const reassignHost = (
  doc: WorkspaceDocument,
  from: string,
  to: string,
): WorkspaceDocument => {
  const reassign = (project: ProjectConfig) =>
    getProjectHostId(project) === from
      ? { ...project, hostId: to === "local" ? undefined : to }
      : project;
  const activeHostId =
    (doc.activeHostId || LOCAL_HOST_ID) === from
      ? to
      : doc.activeHostId || LOCAL_HOST_ID;
  const currentLast = doc.lastActiveProjectIdByHost ?? {};
  let lastActiveProjectIdByHost = currentLast;
  if (from in currentLast) {
    const { [from]: moved, ...rest } = currentLast;
    const preferMoved = (doc.activeHostId || LOCAL_HOST_ID) === from;
    lastActiveProjectIdByHost =
      preferMoved || !(to in rest) ? { ...rest, [to]: moved ?? null } : rest;
  }
  return {
    ...doc,
    activeHostId,
    closedProjects: doc.closedProjects.map(reassign),
    lastActiveProjectIdByHost,
    projects: doc.projects.map(reassign),
  };
};

/** Everything that closed or was purged during the transition. */
export const removalBetween = (
  before: WorkspaceDocument,
  after: WorkspaceDocument,
): WorkspaceRemoval => {
  if (
    before.projects === after.projects &&
    before.closedProjects === after.closedProjects &&
    before.chats === after.chats
  ) {
    return {
      doc: after,
      closedProjectIds: [],
      removedChatIds: [],
      removedProjectIds: [],
    };
  }
  const projectIds = new Set(allProjectsOf(after).map((project) => project.id));
  const closedIds = new Set(after.closedProjects.map((project) => project.id));
  const chatIds = new Set(after.chats.map((chat) => chat.id));
  return {
    doc: after,
    closedProjectIds: before.projects
      .filter((project) => closedIds.has(project.id))
      .map((project) => project.id),
    removedChatIds: before.chats
      .map((chat) => chat.id)
      .filter((id) => !chatIds.has(id)),
    removedProjectIds: allProjectsOf(before)
      .map((project) => project.id)
      .filter((id) => !projectIds.has(id)),
  };
};

/** `record` without the entries `keep` rejects; itself when it keeps all. */
const filterRecord = <T>(
  record: Record<string, T>,
  keep: (key: string, value: T) => boolean,
): Record<string, T> => {
  const entries = Object.entries(record);
  const kept = entries.filter(([key, value]) => keep(key, value));
  return kept.length === entries.length ? record : Object.fromEntries(kept);
};

/** Drops drafts and transcripts of projects and chats no longer present. */
export const pruneOrphans = (doc: WorkspaceDocument): WorkspaceDocument => {
  const projectIds = new Set(allProjectsOf(doc).map((project) => project.id));
  const chatIds = new Set(doc.chats.map((chat) => chat.id));
  return {
    ...doc,
    draftChatIdByProject: filterRecord(
      doc.draftChatIdByProject,
      (projectId, chatId) =>
        projectIds.has(projectId) && (chatId === null || chatIds.has(chatId)),
    ),
    messagesByChatId: filterRecord(doc.messagesByChatId, (chatId) =>
      chatIds.has(chatId),
    ),
  };
};

/** Each row, or the held row of its id when the two are equal. */
const holding = <T extends { id: string }>(
  rows: T[],
  held: ReadonlyMap<string, T>,
): T[] =>
  rows.map((row) => {
    const same = held.get(row.id);
    return same && same !== row && isDeepEqualData(row, same) ? same : row;
  });

/** `previous` when `next` holds the same rows in the same order. */
const sameRowsOr = <T>(next: T[], previous: T[]): T[] =>
  next.length === previous.length &&
  next.every((row, index) => row === previous[index])
    ? previous
    : next;

/**
 * Repairs raw project and chat lists with the codec (invalid rows dropped,
 * one project per path on each host) and settles the document around them.
 * Rows the document already holds are not decoded again, and a list whose
 * rows all held is the document's own: applying a host's change to one chat
 * leaves every other project and chat, and the lists, as they were.
 */
export const settleRaw = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  raw: { chats: unknown[]; closedProjects: unknown[]; projects: unknown[] },
): WorkspaceDocument => {
  const kept = new Set<unknown>([...allProjectsOf(doc), ...doc.chats]);
  const decoded = decodeCatalogEntries(raw, settings, undefined, kept);
  // A row that arrived equal to the one held (a whole catalog reloaded) is
  // the held one.
  const heldProjects = new Map(
    allProjectsOf(doc).map((project) => [project.id, project]),
  );
  const heldChats = new Map(doc.chats.map((chat) => [chat.id, chat]));
  const next = settle(
    pruneOrphans({
      ...doc,
      chats: holding(decoded.chats, heldChats),
      closedProjects: holding(decoded.closedProjects, heldProjects),
      projects: holding(decoded.projects, heldProjects),
    }),
    settings,
  );
  return {
    ...next,
    chats: sameRowsOr(next.chats, doc.chats),
    closedProjects: sameRowsOr(next.closedProjects, doc.closedProjects),
    projects: sameRowsOr(next.projects, doc.projects),
  };
};

export const isRecordWithId = (
  value: unknown,
): value is Record<string, unknown> & { id: string } =>
  value !== null &&
  typeof value === "object" &&
  typeof (value as Record<string, unknown>).id === "string";

/** Stamps a host's row with its host, which its own catalog does not say. */
export const withHost = (project: Record<string, unknown>, hostId: string) =>
  hostId === LOCAL_HOST_ID ? project : { ...project, hostId };

/**
 * Takes a chat out of a project's open chats. When it was the active one,
 * the open chat that took its place (else the one before it) becomes active.
 */
export const withoutOpenChats = (
  ui: ProjectUiState,
  archived: ReadonlySet<string>,
): ProjectUiState => {
  const openChatIds = ui.openChatIds.filter((id) => !archived.has(id));
  if (openChatIds.length === ui.openChatIds.length) return ui;
  let activeChatId = ui.activeChatId;
  if (activeChatId && archived.has(activeChatId)) {
    const index = ui.openChatIds.indexOf(activeChatId);
    activeChatId =
      ui.openChatIds.slice(index + 1).find((id) => !archived.has(id)) ??
      openChatIds.at(-1) ??
      null;
  }
  return { ...ui, activeChatId, openChatIds };
};

/** Shows one chat alone, closing every other column. */
export const showOnly = (
  ui: ProjectUiState,
  chatId: string,
): ProjectUiState => ({
  ...ui,
  activeChatId: chatId,
  openChatIds: [chatId],
  chatColumnWidths: {},
});

/**
 * Focuses a chat where it is already open; otherwise shows it in the active
 * chat's column, at that column's width, leaving the split chats alone.
 */
export const showInActiveColumn = (
  ui: ProjectUiState,
  chatId: string,
): ProjectUiState => {
  if (ui.openChatIds.includes(chatId)) return { ...ui, activeChatId: chatId };
  const replacedId = ui.activeChatId;
  if (
    ui.openChatIds.length <= 1 ||
    !replacedId ||
    !ui.openChatIds.includes(replacedId)
  ) {
    return showOnly(ui, chatId);
  }
  const { [replacedId]: width, ...widths } = ui.chatColumnWidths;
  return {
    ...ui,
    activeChatId: chatId,
    chatColumnWidths:
      width === undefined ? widths : { ...widths, [chatId]: width },
    openChatIds: ui.openChatIds.map((id) => (id === replacedId ? chatId : id)),
  };
};

/**
 * Next open Project on `hostId` when the active one leaves. Stays on the same
 * Host (falling back to null, i.e. that Host's empty workspace) rather than
 * jumping the user to another machine.
 */
export const nextOpenProjectOnHost = (
  projects: readonly ProjectConfig[],
  hostId: string,
  closing?: ProjectConfig | null,
): string | null => {
  if (closing && isStandaloneChatProject(closing)) {
    const busy = shownStandaloneChatProject(projects, null, hostId);
    if (busy) return busy.id;
  }
  const sameHost = projects.filter((project) =>
    isProjectOnHost(project, hostId),
  );
  if (closing && isOrdinaryProject(closing)) {
    return sameHost.find(isOrdinaryProject)?.id ?? null;
  }
  return sameHost[0]?.id ?? null;
};

/**
 * Reconciles `activeHostId` and `lastActiveProjectIdByHost` with the settled
 * `projects` and `activeProjectId`, preserving object identity when unchanged.
 */
const settleHostFocus = (
  projects: readonly ProjectConfig[],
  activeProjectId: string | null,
  currentHostId: string | undefined,
  currentLastByHost: Record<string, string | null> | undefined,
): {
  activeHostId: string;
  lastActiveProjectIdByHost: Record<string, string | null>;
} => {
  const activeProject = activeProjectId
    ? (projects.find((project) => project.id === activeProjectId) ?? null)
    : null;
  const activeHostId = activeProject
    ? getProjectHostId(activeProject)
    : currentHostId || LOCAL_HOST_ID;

  const prev = currentLastByHost ?? {};
  const openById = new Map(projects.map((project) => [project.id, project]));
  const next: Record<string, string | null> = {};
  for (const [hostId, rememberedId] of Object.entries(prev)) {
    if (rememberedId === null) {
      next[hostId] = null;
      continue;
    }
    const open = openById.get(rememberedId);
    if (open && getProjectHostId(open) === hostId) {
      next[hostId] = rememberedId;
    }
  }
  if (activeProjectId !== null || activeHostId in next) {
    next[activeHostId] = activeProjectId;
  }

  return {
    activeHostId,
    lastActiveProjectIdByHost: sameRecord(prev, next) ? prev : next,
  };
};

/**
 * Enforces the invariant on every project and returns a document in which
 * anything that already held keeps its identity. An open project without a
 * live chat gets a default one, registered as its draft, except a standalone
 * project whose chats were all deleted: it closes instead, since a new chat
 * there would share the deleted one's folder.
 */
export const settle = (
  doc: WorkspaceDocument,
  settings: AppSettings,
): WorkspaceDocument => {
  let chats = doc.chats;
  let messagesByChatId = doc.messagesByChatId;
  let draftChatIdByProject = doc.draftChatIdByProject;
  // Each project reads only its own chats, grouped once.
  const chatsByProject = chatsByProjectOf(chats);
  const chatsOf = (projectId: string) => chatsByProject.get(projectId) ?? [];

  const sanitized = (project: ProjectConfig, activeChatId: string | null) => {
    const shown = sanitizeProjectUiForChats(
      chatsOf(project.id),
      project.id,
      // Only a Project opened as a folder has split chats; the Chats view
      // shows one chat at a time.
      isOrdinaryProject(project)
        ? project.ui
        : { ...project.ui, multiChat: false },
      activeChatId,
    );
    // Not a mode of its own: saved state says whether split chats are open.
    const ui = { ...shown, multiChat: shown.openChatIds.length > 1 };
    return sameUi(ui, project.ui) ? project : { ...project, ui };
  };

  let projectsChanged = false;
  const closedStandalone: ProjectConfig[] = [];
  const projects = doc.projects.flatMap((project) => {
    let activeChatId = ensureActiveChatForProject(
      chatsOf(project.id),
      project.id,
      project.ui.activeChatId,
    );
    if (
      !activeChatId &&
      isStandaloneChatProject(project) &&
      chatsOf(project.id).length
    ) {
      closedStandalone.push(project);
      projectsChanged = true;
      return [];
    }
    if (!activeChatId) {
      const chat = createDefaultChatConfig(
        project,
        defaultsFor(doc, settings, getProjectHostId(project)),
      );
      chats = [...chats, chat];
      chatsByProject.set(project.id, [...chatsOf(project.id), chat]);
      messagesByChatId = { ...messagesByChatId, [chat.id]: [] };
      draftChatIdByProject = { ...draftChatIdByProject, [project.id]: chat.id };
      activeChatId = chat.id;
    }
    const next = sanitized(project, activeChatId);
    projectsChanged ||= next !== project;
    return [next];
  });

  let closedChanged = closedStandalone.length > 0;
  const closedProjects = [...doc.closedProjects, ...closedStandalone].map(
    (project) => {
      const next = sanitized(
        project,
        ensureActiveChatForProject(
          chatsOf(project.id),
          project.id,
          project.ui.activeChatId,
        ),
      );
      closedChanged ||= next !== project;
      return next;
    },
  );

  // A shown standalone chat that closed hands over to another open one on its
  // Host (a busy chat working unshown) before any other Project on that Host.
  // Any other vanishing active project stays on its Host rather than jumping
  // to another machine.
  const closedShownChat = closedStandalone.find(
    (project) => project.id === doc.activeProjectId,
  );
  const settledProjects = projectsChanged ? projects : doc.projects;
  const activeStillOpen =
    doc.activeProjectId !== null &&
    settledProjects.some((project) => project.id === doc.activeProjectId);
  const fallbackHostId = closedShownChat
    ? getProjectHostId(closedShownChat)
    : doc.activeHostId || LOCAL_HOST_ID;
  const activeProjectId =
    doc.activeProjectId === null
      ? null
      : activeStillOpen
        ? doc.activeProjectId
        : nextOpenProjectOnHost(
            settledProjects,
            fallbackHostId,
            closedShownChat,
          );

  const hostFocus = settleHostFocus(
    settledProjects,
    activeProjectId,
    fallbackHostId,
    doc.lastActiveProjectIdByHost,
  );

  return {
    activeHostId: hostFocus.activeHostId,
    activeProjectId,
    chats,
    closedProjects: closedChanged ? closedProjects : doc.closedProjects,
    draftChatIdByProject,
    lastActiveProjectIdByHost: hostFocus.lastActiveProjectIdByHost,
    messagesByChatId,
    projects: settledProjects,
  };
};
