// The workspace document: the projects the user has open or closed, their
// chats, and which of them is showing. Operations are pure. Transitions
// that close or purge projects or chats also report what left.
// `settle` enforces the invariants the rest of the app relies on:
//
//   every open project has a live chat, its active chat is one of them, its
//   open chats are live chats of that project (the active one among them),
//   the active project is an open project, and `activeHostId` matches the
//   active project's Host whenever one is active.
//
// The zustand actions are thin wrappers, `set(state => op(state, …))`; the
// "which chat is showing" question is answered in this file alone. The
// primitives (`sanitizeProjectUiForChats`, the default chat) come from the
// shared codec, so the main process settles persisted state the same way.

import {
  chatsByProjectOf,
  decodeCatalogEntries,
  ensureActiveChatForProject,
  ensureActiveProject,
  mergeWorkspaceAndCatalog,
  projectDirectoryKey,
  sanitizeProjectUiForChats,
} from "@dream/desktop-shared/persisted-state-codec.js";
import {
  getProjectHostId,
  LOCAL_HOST_ID,
} from "@dream/protocol/catalog-entries.js";
import { isDeepEqualData, type UIMessage } from "ai";
import {
  createDefaultChatConfig,
  createProjectConfig,
} from "@/lib/ide-defaults";
import type {
  AppSettings,
  ChatConfig,
  PersistedWorkspaceProject,
  ProjectConfig,
  ProjectUiState,
  ProjectWorktreeInfo,
} from "@/types/ide";
import {
  isBotProject,
  isOrdinaryProject,
  isProjectOnHost,
  isStandaloneChatProject,
  lastUsedOrdinaryProject,
  shownBotProject,
  shownStandaloneChatProject,
} from "../project-kind";

export interface WorkspaceDocument {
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

const isLiveChatOf = (chat: ChatConfig, projectId: string) =>
  chat.projectId === projectId && chat.deletedAt === null;

const directoryOf = (project: ProjectConfig) =>
  projectDirectoryKey(project.path, getProjectHostId(project));

const replaceProject = (projects: ProjectConfig[], project: ProjectConfig) =>
  projects.map((item) => (item.id === project.id ? project : item));

const updateUi = (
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

const allProjectsOf = (doc: WorkspaceDocument) => [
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
const removalBetween = (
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
const pruneOrphans = (doc: WorkspaceDocument): WorkspaceDocument => {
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
const settleRaw = (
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

const isRecordWithId = (
  value: unknown,
): value is Record<string, unknown> & { id: string } =>
  value !== null &&
  typeof value === "object" &&
  typeof (value as Record<string, unknown>).id === "string";

/** Stamps a host's row with its host, which its own catalog does not say. */
const withHost = (project: Record<string, unknown>, hostId: string) =>
  hostId === LOCAL_HOST_ID ? project : { ...project, hostId };

/**
 * Takes a chat out of a project's open chats. When it was the active one,
 * the open chat that took its place (else the one before it) becomes active.
 */
const withoutOpenChats = (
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

/** Shows one chat alone: the single-column focus. */
const showOnly = (ui: ProjectUiState, chatId: string): ProjectUiState => ({
  ...ui,
  activeChatId: chatId,
  openChatIds: [chatId],
  chatColumnWidths: {},
});

/**
 * Next open Project on `hostId` when the active one leaves. Stays on the same
 * Host (falling back to null, i.e. that Host's empty workspace) rather than
 * jumping the user to another machine.
 */
const nextOpenProjectOnHost = (
  projects: readonly ProjectConfig[],
  hostId: string,
  closing?: ProjectConfig | null,
): string | null => {
  if (closing && isStandaloneChatProject(closing)) {
    const busy = shownStandaloneChatProject(projects, null, hostId);
    if (busy) return busy.id;
  }
  if (closing && isBotProject(closing)) {
    const busy = shownBotProject(projects, null, hostId);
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
    const ui = sanitizeProjectUiForChats(
      chatsOf(project.id),
      project.id,
      // Only a Project opened as a folder shows chats side by side; the
      // Chats and Bots views show one chat at a time.
      isOrdinaryProject(project)
        ? project.ui
        : { ...project.ui, multiChat: false },
      activeChatId,
    );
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
      const chat = createDefaultChatConfig(project, settings);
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

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

export interface OpenProjectOptions {
  /** `false` opens the project without switching to it. */
  activate?: boolean;
  /** The host the path is on; the local host when absent. */
  hostId?: string;
  /** Shapes a project that did not exist yet (name, model, initial view). */
  create?: (project: ProjectConfig) => ProjectConfig;
  /** A chat to seed into the project and show alone (a branched chat). */
  seed?: (project: ProjectConfig) => SeededChat | null;
  /**
   * Marks the project as a git worktree. Fills in projects without worktree
   * info; with `replaceWorktree`, a fresh record replaces a stale one.
   */
  worktree?: ProjectWorktreeInfo | null;
  replaceWorktree?: boolean;
  /**
   * Open standalone projects to leave open when a standalone project is
   * shown: busy standalone chats and Bots (a turn running or waiting, a
   * terminal), which keep working unshown.
   */
  keepOpen?: ReadonlySet<string>;
}

/**
 * Opens the project at `path`: brings an open one forward, reopens a closed
 * one with its chats, or creates it. The result names the project and the
 * chat it shows.
 */
export const openProject = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  path: string,
  options: OpenProjectOptions = {},
): { doc: WorkspaceDocument; chatId: string | null; projectId: string } => {
  // A known standalone project, however it is opened, closes the other open
  // ones of its kind, except those in `keepOpen`: the Chats tab and the Bots
  // tab each stand for one.
  const known = allProjectsOf(doc).find(
    (project) =>
      directoryOf(project) ===
      projectDirectoryKey(path, options.hostId ?? LOCAL_HOST_ID),
  );
  if (known?.standalone) {
    const kind = known.standalone.kind;
    const knownHostId = getProjectHostId(known);
    for (const project of doc.projects) {
      if (
        project.id !== known.id &&
        project.standalone?.kind === kind &&
        getProjectHostId(project) === knownHostId &&
        !options.keepOpen?.has(project.id)
      ) {
        doc = moveProjectToClosed(doc, settings, project.id);
      }
    }
  }
  const activate = options.activate !== false;
  const lastUsedAt = new Date().toISOString();
  const worktree = options.worktree ?? null;
  const withWorktree = (project: ProjectConfig): ProjectConfig =>
    worktree && (options.replaceWorktree || !project.worktree)
      ? { ...project, worktree }
      : project;

  let project: ProjectConfig;
  let projects: ProjectConfig[];
  let closedProjects = doc.closedProjects;
  let draftChatIdByProject = doc.draftChatIdByProject;

  const hostId = options.hostId ?? LOCAL_HOST_ID;
  const directory = projectDirectoryKey(path, hostId);
  const atDirectory = (project: ProjectConfig) =>
    directoryOf(project) === directory;
  const openProject = doc.projects.find(atDirectory);
  if (openProject) {
    project = withWorktree({ ...openProject, lastUsedAt });
    projects = replaceProject(doc.projects, project);
  } else {
    const closedProject = doc.closedProjects.find(atDirectory);
    if (closedProject) {
      project = withWorktree({ ...closedProject, lastUsedAt, path });
      closedProjects = doc.closedProjects.filter(
        (item) => item.id !== closedProject.id && !atDirectory(item),
      );
    } else {
      project = withWorktree(createProjectConfig(path, settings));
      if (hostId !== LOCAL_HOST_ID) project = { ...project, hostId };
      project = options.create?.(project) ?? project;
      draftChatIdByProject = { ...draftChatIdByProject, [project.id]: null };
    }
    projects = [...doc.projects, project];
  }

  let chats = doc.chats;
  let messagesByChatId = doc.messagesByChatId;
  const seeded = options.seed?.(project) ?? null;
  if (seeded) {
    chats = [...chats, seeded.chat];
    messagesByChatId = {
      ...messagesByChatId,
      [seeded.chat.id]: seeded.messages,
    };
    project = { ...project, ui: showOnly(project.ui, seeded.chat.id) };
    projects = replaceProject(projects, project);
  }

  const settled = settle(
    {
      ...doc,
      activeProjectId: activate ? project.id : doc.activeProjectId,
      chats,
      closedProjects,
      draftChatIdByProject,
      messagesByChatId,
      projects,
    },
    settings,
  );
  const shown = settled.projects.find((item) => item.id === project.id);
  return {
    chatId: seeded?.chat.id ?? shown?.ui.activeChatId ?? null,
    doc: settled,
    projectId: project.id,
  };
};

/** `openProject`, reporting the projects it closed on the way. */
export const showProject = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  path: string,
  options?: OpenProjectOptions,
): WorkspaceRemoval =>
  removalBetween(doc, openProject(doc, settings, path, options).doc);

const moveProjectToClosed = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
): WorkspaceDocument => {
  const closedProject = doc.projects.find(
    (project) => project.id === projectId,
  );
  if (!closedProject) {
    return settle(doc, settings);
  }
  const directory = directoryOf(closedProject);
  const closedHostId = getProjectHostId(closedProject);
  const projects = doc.projects.filter((project) => project.id !== projectId);
  return settle(
    {
      ...doc,
      activeHostId:
        doc.activeProjectId === projectId ? closedHostId : doc.activeHostId,
      activeProjectId:
        doc.activeProjectId === projectId
          ? nextOpenProjectOnHost(projects, closedHostId, closedProject)
          : doc.activeProjectId,
      closedProjects: [
        ...doc.closedProjects.filter(
          (project) =>
            project.id !== closedProject.id &&
            directoryOf(project) !== directory,
        ),
        { ...closedProject, lastUsedAt: new Date().toISOString() },
      ],
      projects,
    },
    settings,
  );
};

/** Moves an open project to the closed list; the next open project shows. */
export const closeProject = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
): WorkspaceRemoval =>
  removalBetween(doc, moveProjectToClosed(doc, settings, projectId));

// ---------------------------------------------------------------------------
// Standalone projects (GLOSSARY.md, Standalone chat)
// ---------------------------------------------------------------------------

type OpenStandaloneOptions = Pick<
  OpenProjectOptions,
  "hostId" | "create" | "keepOpen"
>;

/** Which tab a standalone project belongs to: the Chats tab or the Bots tab. */
type StandaloneKind = NonNullable<ProjectConfig["standalone"]>["kind"];

/**
 * Shows the standalone project at `path` on `hostId`, opening it (or
 * creating it with `create`), and closes every other open standalone
 * project of its kind except those in `keepOpen`: the Chats tab or the Bots
 * tab stands for the one shown, and busy standalone chats keep working
 * unshown until a later switch finds them idle.
 */
const openStandaloneProject = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  path: string,
  options: OpenStandaloneOptions = {},
  kind: StandaloneKind = "chat",
) => {
  const hostId = options.hostId ?? LOCAL_HOST_ID;
  const directory = projectDirectoryKey(path, hostId);
  const closedProjectIds = doc.projects
    .filter(
      (project) =>
        project.standalone?.kind === kind &&
        getProjectHostId(project) === hostId &&
        directoryOf(project) !== directory &&
        !options.keepOpen?.has(project.id),
    )
    .map((project) => project.id);
  let next = doc;
  for (const projectId of closedProjectIds) {
    next = moveProjectToClosed(next, settings, projectId);
  }
  return openProject(next, settings, path, options);
};

export const showStandaloneProject = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  path: string,
  options?: OpenStandaloneOptions,
): WorkspaceRemoval & { chatId: string | null; projectId: string } => {
  const {
    doc: next,
    chatId,
    projectId,
  } = openStandaloneProject(doc, settings, path, options);
  return { ...removalBetween(doc, next), chatId, projectId };
};

/**
 * Shows a Bot's Project, open or closed, and closes the other open Bots'
 * except those in `keepOpen` (busy ones, which keep working unshown): the
 * Bots tab stands for one Bot at a time. Null when this window does not
 * know the Project.
 */
export const showBotProject = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  keepOpen?: ReadonlySet<string>,
): (WorkspaceRemoval & { projectId: string }) | null => {
  const project = allProjectsOf(doc).find((item) => item.id === projectId);
  if (!project || !isBotProject(project)) return null;
  const { doc: next } = openStandaloneProject(
    doc,
    settings,
    project.path,
    { hostId: getProjectHostId(project), keepOpen },
    "bot",
  );
  return { ...removalBetween(doc, next), projectId };
};

/**
 * The standalone project on `hostId`, open or closed, whose only chat is
 * still empty: "New chat" shows it again rather than making another folder.
 */
export const findStandaloneDraft = (
  doc: WorkspaceDocument,
  hostId: string,
  accepts?: (chat: ChatConfig) => boolean,
): ProjectConfig | null => {
  const chatsByProject = chatsByProjectOf(doc.chats);
  return (
    allProjectsOf(doc).find((project) => {
      if (
        !isStandaloneChatProject(project) ||
        getProjectHostId(project) !== hostId
      ) {
        return false;
      }
      const chats = chatsByProject.get(project.id) ?? [];
      const [chat] = chats;
      return (
        chats.length === 1 &&
        chat !== undefined &&
        chat.deletedAt === null &&
        chat.messageCount === 0 &&
        (doc.messagesByChatId[chat.id]?.length ?? 0) === 0 &&
        (accepts?.(chat) ?? true)
      );
    }) ?? null
  );
};

/**
 * Turns a standalone chat's project into an ordinary one in the folder its
 * chat folder was moved to (`moved`, as its Host reported it), and opens it
 * with the requested chat focused. Its other chats go with it. The Host's
 * catalog change may have arrived first: a project already re-pointed to
 * `moved` is opened the same way.
 */
export const promoteStandaloneChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  chatId: string,
  moved: { name: string; path: string },
): { doc: WorkspaceDocument; chatId: string | null } => {
  const chat = doc.chats.find((item) => item.id === chatId);
  const project = allProjectsOf(doc).find(
    (item) => item.id === chat?.projectId,
  );
  if (!chat || !project) return { doc, chatId: null };
  const hostId = getProjectHostId(project);
  const alreadyMoved =
    project.standalone === null &&
    projectDirectoryKey(project.path, hostId) ===
      projectDirectoryKey(moved.path, hostId);
  if (!isStandaloneChatProject(project) && !alreadyMoved) {
    return { doc, chatId: null };
  }
  const promote = (item: ProjectConfig): ProjectConfig =>
    item.id === project.id
      ? {
          ...item,
          name: moved.name,
          path: moved.path,
          standalone: null,
          ui: { ...item.ui, activeChatId: chatId },
        }
      : item;
  const promoted = {
    ...doc,
    closedProjects: doc.closedProjects.map(promote),
    projects: doc.projects.map(promote),
  };
  return openProject(promoted, settings, moved.path, { hostId });
};

/** Replaces the open project list (a reorder, or the shell's sync). */
export const setProjects = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projects: ProjectConfig[],
): WorkspaceDocument => settle({ ...doc, projects }, settings);

/**
 * Reorders the ordinary (Code view) project tabs belonging to `hostId`
 * without disturbing standalone projects or projects on other Hosts.
 */
export const reorderOrdinaryProjectsOnHost = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  fromIndex: number,
  toIndex: number,
  hostId: string = doc.activeHostId || LOCAL_HOST_ID,
): WorkspaceDocument => {
  const hostIndices: number[] = [];
  for (let index = 0; index < doc.projects.length; index++) {
    const project = doc.projects[index];
    if (isOrdinaryProject(project) && isProjectOnHost(project, hostId)) {
      hostIndices.push(index);
    }
  }
  if (
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= hostIndices.length ||
    toIndex >= hostIndices.length
  ) {
    return doc;
  }
  const reordered = hostIndices.map((index) => doc.projects[index]);
  const [moved] = reordered.splice(fromIndex, 1);
  if (!moved) return doc;
  reordered.splice(toIndex, 0, moved);
  const projects = [...doc.projects];
  for (let i = 0; i < hostIndices.length; i++) {
    const slot = hostIndices[i];
    const item = reordered[i];
    if (slot !== undefined && item !== undefined) {
      projects[slot] = item;
    }
  }
  return settle({ ...doc, projects }, settings);
};

/** Makes an open project the active one, aligning `activeHostId`, and marks it used. */
export const activateProject = (
  doc: WorkspaceDocument,
  projectId: string | null,
): WorkspaceDocument => {
  const currentHostId = doc.activeHostId || LOCAL_HOST_ID;
  const currentLast = doc.lastActiveProjectIdByHost ?? {};
  if (projectId === null) {
    if (
      doc.activeProjectId === null &&
      currentLast[currentHostId] === null &&
      doc.activeHostId === currentHostId
    ) {
      return doc;
    }
    return {
      ...doc,
      activeHostId: currentHostId,
      activeProjectId: null,
      lastActiveProjectIdByHost: { ...currentLast, [currentHostId]: null },
    };
  }
  const activeProject =
    doc.projects.find((project) => project.id === projectId) ?? null;
  const activeProjectId =
    activeProject?.id ?? nextOpenProjectOnHost(doc.projects, currentHostId);
  if (!activeProjectId) {
    return {
      ...doc,
      activeHostId: currentHostId,
      activeProjectId: null,
      lastActiveProjectIdByHost: { ...currentLast, [currentHostId]: null },
    };
  }
  const resolvedProject =
    activeProject ??
    doc.projects.find((project) => project.id === activeProjectId);
  const nextHostId = resolvedProject
    ? getProjectHostId(resolvedProject)
    : currentHostId;
  if (
    activeProjectId === doc.activeProjectId &&
    nextHostId === doc.activeHostId &&
    currentLast[nextHostId] === activeProjectId
  ) {
    return doc;
  }
  const lastUsedAt = new Date().toISOString();
  return {
    ...doc,
    activeHostId: nextHostId,
    activeProjectId,
    lastActiveProjectIdByHost: {
      ...currentLast,
      [nextHostId]: activeProjectId,
    },
    projects: doc.projects.map((project) =>
      project.id === activeProjectId ? { ...project, lastUsedAt } : project,
    ),
  };
};

/**
 * Switches the Machine switcher to `hostId`, saving the current Host's active
 * project and restoring `hostId`'s remembered (or most recently used) one.
 */
export const switchHost = (
  doc: WorkspaceDocument,
  hostId: string,
): WorkspaceDocument => {
  const nextHostId = hostId || LOCAL_HOST_ID;
  const currentHostId = doc.activeHostId || LOCAL_HOST_ID;
  if (currentHostId === nextHostId) return doc;
  const rememberedByHost: Record<string, string | null> = {
    ...(doc.lastActiveProjectIdByHost ?? {}),
    [currentHostId]: doc.activeProjectId,
  };
  const rememberedId = rememberedByHost[nextHostId] ?? null;
  const remembered =
    rememberedId !== null
      ? doc.projects.find(
          (project) =>
            project.id === rememberedId && isProjectOnHost(project, nextHostId),
        )
      : null;
  const restored =
    remembered ??
    lastUsedOrdinaryProject(doc.projects, nextHostId) ??
    shownStandaloneChatProject(doc.projects, null, nextHostId) ??
    shownBotProject(doc.projects, null, nextHostId) ??
    null;
  return activateProject(
    {
      ...doc,
      activeHostId: nextHostId,
      lastActiveProjectIdByHost: rememberedByHost,
    },
    restored?.id ?? null,
  );
};

/**
 * Cycles through the open ordinary Projects (Code view tabs) on `hostId`.
 * From the new-project page or Chats/Bots view, Next lands on the first tab
 * and Previous on the last.
 */
export const cycleOrdinaryProject = (
  doc: WorkspaceDocument,
  step: 1 | -1,
  hostId: string = doc.activeHostId || LOCAL_HOST_ID,
): WorkspaceDocument => {
  const projects = doc.projects.filter(
    (project) => isOrdinaryProject(project) && isProjectOnHost(project, hostId),
  );
  if (projects.length === 0) return doc;
  const index = projects.findIndex(
    (project) => project.id === doc.activeProjectId,
  );
  const nextIndex =
    index === -1
      ? step === 1
        ? 0
        : projects.length - 1
      : (index + step + projects.length) % projects.length;
  const next = projects[nextIndex];
  return next && next.id !== doc.activeProjectId
    ? activateProject(doc, next.id)
    : doc;
};

/** Switches to the Code view on `activeHostId`: last-used ordinary Project or empty page. */
export const showCodeView = (doc: WorkspaceDocument): WorkspaceDocument => {
  const hostId = doc.activeHostId || LOCAL_HOST_ID;
  return activateProject(
    doc,
    lastUsedOrdinaryProject(doc.projects, hostId)?.id ?? null,
  );
};

const withoutProjects = (
  doc: WorkspaceDocument,
  removed: ReadonlySet<string>,
): WorkspaceDocument => {
  const keep = (project: ProjectConfig) => !removed.has(project.id);
  const removedActive =
    doc.activeProjectId !== null && removed.has(doc.activeProjectId)
      ? (doc.projects.find((project) => project.id === doc.activeProjectId) ??
        null)
      : null;
  const projects = doc.projects.filter(keep);
  const activeHostId = removedActive
    ? getProjectHostId(removedActive)
    : doc.activeHostId || LOCAL_HOST_ID;
  return pruneOrphans({
    ...doc,
    activeHostId,
    activeProjectId: removedActive
      ? nextOpenProjectOnHost(projects, activeHostId, removedActive)
      : doc.activeProjectId,
    chats: doc.chats.filter((chat) => !removed.has(chat.projectId)),
    closedProjects: doc.closedProjects.filter(keep),
    projects,
  });
};

/**
 * Takes projects out of the document for good, open or closed, with their
 * chats. A removed active project hands over to the next open one on its Host.
 */
export const removeProjects = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectIds: Iterable<string>,
): WorkspaceRemoval => {
  const removed = new Set(projectIds);
  if (!allProjectsOf(doc).some((project) => removed.has(project.id))) {
    return removalBetween(doc, doc);
  }
  return removalBetween(doc, settle(withoutProjects(doc, removed), settings));
};

/**
 * Removes every project on `hostId`, with their chats. When `hostId` was the
 * active remote Host, switches focus back to the home Host.
 */
export const removeHostProjects = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  hostId: string,
): WorkspaceRemoval => {
  const ids = allProjectsOf(doc)
    .filter((project) => getProjectHostId(project) === hostId)
    .map((project) => project.id);
  const currentLast = doc.lastActiveProjectIdByHost ?? {};
  const hasHostEntry = hostId in currentLast;
  const activeProject = doc.activeProjectId
    ? (doc.projects.find((project) => project.id === doc.activeProjectId) ??
      null)
    : null;
  const switchingAway =
    hostId !== LOCAL_HOST_ID &&
    ((doc.activeHostId || LOCAL_HOST_ID) === hostId ||
      (activeProject !== null && getProjectHostId(activeProject) === hostId));
  if (ids.length === 0 && !hasHostEntry && !switchingAway) {
    return removalBetween(doc, doc);
  }
  let next = ids.length ? withoutProjects(doc, new Set(ids)) : doc;
  if (switchingAway) {
    next = switchHost(next, LOCAL_HOST_ID);
  }
  if (hostId in (next.lastActiveProjectIdByHost ?? {})) {
    const { [hostId]: _dropped, ...rest } =
      next.lastActiveProjectIdByHost ?? {};
    next = { ...next, lastActiveProjectIdByHost: rest };
  }
  return removalBetween(doc, settle(next, settings));
};

/**
 * The document as loaded at startup. Each project's active chat that is
 * still empty is registered as its draft, so "new chat" shows it again
 * instead of creating another.
 */
export const restore = (
  loaded: Omit<
    WorkspaceDocument,
    "activeHostId" | "draftChatIdByProject" | "lastActiveProjectIdByHost"
  > &
    Partial<
      Pick<WorkspaceDocument, "activeHostId" | "lastActiveProjectIdByHost">
    >,
  settings: AppSettings,
): WorkspaceDocument => {
  const draftChatIdByProject: Record<string, string | null> = {};
  for (const project of [...loaded.projects, ...loaded.closedProjects]) {
    const activeChat = loaded.chats.find(
      (chat) => chat.id === project.ui.activeChatId,
    );
    if (
      activeChat &&
      activeChat.deletedAt === null &&
      activeChat.messageCount === 0
    ) {
      draftChatIdByProject[project.id] = activeChat.id;
    }
  }
  const { closedProjects, projects } = oneOpenPerStandaloneKind(loaded);
  return settle(
    {
      ...loaded,
      activeHostId: loaded.activeHostId ?? LOCAL_HOST_ID,
      activeProjectId: ensureActiveProject(projects, loaded.activeProjectId),
      closedProjects,
      draftChatIdByProject,
      lastActiveProjectIdByHost: loaded.lastActiveProjectIdByHost ?? {},
      projects,
    },
    settings,
  );
};

/**
 * Keeps one open standalone project of each kind per Host, the active one
 * where it is of that kind, else the one of that kind used last on that Host;
 * the others are closed. Busy standalone projects left open when the app quit
 * close here, and a saved workspace from before the kinds were apart may hold
 * more.
 */
const oneOpenPerStandaloneKind = ({
  activeProjectId,
  closedProjects,
  projects,
}: Pick<
  WorkspaceDocument,
  "activeProjectId" | "closedProjects" | "projects"
>) => {
  const hosts = new Set<string>();
  const keep = new Map<string, string>();
  const keyOf = (hostId: string, kind: string) => `${hostId}\0${kind}`;
  for (const project of projects) {
    const kind = project.standalone?.kind;
    if (!kind) continue;
    const hostId = getProjectHostId(project);
    hosts.add(hostId);
    const key = keyOf(hostId, kind);
    if (keep.get(key) === activeProjectId) continue;
    keep.set(key, project.id);
  }
  for (const hostId of hosts) {
    const shownChat = shownStandaloneChatProject(
      projects,
      activeProjectId,
      hostId,
    );
    if (shownChat) keep.set(keyOf(hostId, "chat"), shownChat.id);
    const shownBot = shownBotProject(projects, activeProjectId, hostId);
    if (shownBot) keep.set(keyOf(hostId, "bot"), shownBot.id);
  }
  const closing = projects.filter(
    (project) =>
      project.standalone &&
      keep.get(keyOf(getProjectHostId(project), project.standalone.kind)) !==
        project.id,
  );
  if (closing.length === 0) return { closedProjects, projects };
  const closingIds = new Set(closing.map((project) => project.id));
  return {
    closedProjects: [...closedProjects, ...closing],
    projects: projects.filter((project) => !closingIds.has(project.id)),
  };
};

// ---------------------------------------------------------------------------
// Hosts' catalogs
//
// What exists (projects, chats, their catalog fields) is the host's; whether
// a project is open, where it sits and what it shows are this window's.
// ---------------------------------------------------------------------------

/**
 * Applies catalog changes another client (or the host itself) made on
 * `hostId`. Catalog fields come from the host and this window's workspace
 * fields stay; a project this window did not know arrives closed. A host's
 * changes only ever remove that host's projects and their chats: another
 * host's project with an id it does not know is not gone.
 */
export const applyCatalogChanges = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  hostId: string,
  changes: CatalogChanges,
): WorkspaceRemoval => {
  const hostProjectIds = new Set(
    allProjectsOf(doc)
      .filter((project) => getProjectHostId(project) === hostId)
      .map((project) => project.id),
  );
  const removedProjectIds = new Set(
    (changes.removedProjectIds ?? []).filter((id) => hostProjectIds.has(id)),
  );
  const chatsById = new Map(doc.chats.map((chat) => [chat.id, chat]));
  const removedChatIds = new Set(
    (changes.removedChatIds ?? []).filter((id) => {
      const chat = chatsById.get(id);
      return !chat || hostProjectIds.has(chat.projectId);
    }),
  );
  const incomingProjects = new Map(
    (changes.projects ?? [])
      .filter(isRecordWithId)
      .map((project) => [project.id, withHost(project, hostId)]),
  );
  const incomingChats = new Map(
    (changes.chats ?? []).filter(isRecordWithId).map((chat) => [chat.id, chat]),
  );

  const mergeProject = (project: ProjectConfig): unknown => {
    const incoming = incomingProjects.get(project.id);
    return incoming
      ? {
          ...incoming,
          id: project.id,
          lastUsedAt: project.lastUsedAt,
          ui: project.ui,
        }
      : project;
  };
  const keepProject = (project: ProjectConfig) =>
    !removedProjectIds.has(project.id);
  const knownProjectIds = new Set(
    allProjectsOf(doc).map((project) => project.id),
  );

  return removalBetween(
    doc,
    settleRaw(doc, settings, {
      chats: [
        ...doc.chats
          .filter(
            (chat) =>
              !removedChatIds.has(chat.id) &&
              !removedProjectIds.has(chat.projectId),
          )
          .map((chat): unknown => {
            const incoming = incomingChats.get(chat.id);
            return incoming
              ? { ...incoming, messageCount: chat.messageCount }
              : chat;
          }),
        ...[...incomingChats.values()].filter(
          (chat) => !chatsById.has(chat.id),
        ),
      ],
      closedProjects: [
        ...doc.closedProjects.filter(keepProject).map(mergeProject),
        ...[...incomingProjects.values()].filter(
          (project) => !knownProjectIds.has(project.id as string),
        ),
      ],
      projects: doc.projects.filter(keepProject).map(mergeProject),
    }),
  );
};

/**
 * Loads a just-connected host's whole catalog. The host decides which of
 * its projects exist; this window's last saved workspace rows decide which
 * are open. Projects already showing (from the startup snapshot) keep where
 * they are, open or closed: the tabs may have moved while the host was
 * away. New ones go after them. Other hosts' projects are untouched.
 */
export const loadHostCatalog = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  hostId: string,
  {
    catalog,
    workspaceProjects,
  }: { catalog: HostCatalog; workspaceProjects: PersistedWorkspaceProject[] },
): WorkspaceRemoval => {
  const merged = mergeWorkspaceAndCatalog({
    catalog,
    hostId,
    workspace: { workspaceProjects },
  }) as { chats: unknown[]; closedProjects: unknown[]; projects: unknown[] };

  const onOtherHosts = (project: ProjectConfig) =>
    getProjectHostId(project) !== hostId;
  const otherProjectIds = new Set(
    allProjectsOf(doc)
      .filter(onOtherHosts)
      .map((project) => project.id),
  );

  const idOf = (project: unknown) => (project as { id: string }).id;
  const openIds = new Set(doc.projects.map((project) => project.id));
  const closedIds = new Set(doc.closedProjects.map((project) => project.id));
  const hostProjects = [...merged.projects, ...merged.closedProjects];
  const mergedOpenIds = new Set(merged.projects.map(idOf));
  const isOpen = (project: unknown) =>
    openIds.has(idOf(project)) ||
    (!closedIds.has(idOf(project)) && mergedOpenIds.has(idOf(project)));
  const inPlace = (list: unknown[], previous: ProjectConfig[]) => {
    const index = new Map(
      previous.map((project, position) => [project.id, position]),
    );
    const at = (project: unknown) =>
      index.get(idOf(project)) ?? Number.POSITIVE_INFINITY;
    return list
      .map((project, position) => ({ position, project }))
      .sort((a, b) => at(a.project) - at(b.project) || a.position - b.position)
      .map((item) => item.project);
  };

  return removalBetween(
    doc,
    settleRaw(doc, settings, {
      chats: [
        ...doc.chats.filter((chat) => otherProjectIds.has(chat.projectId)),
        ...merged.chats,
      ],
      closedProjects: inPlace(
        [
          ...doc.closedProjects.filter(onOtherHosts),
          ...hostProjects.filter((project) => !isOpen(project)),
        ],
        doc.closedProjects,
      ),
      projects: inPlace(
        [...doc.projects.filter(onOtherHosts), ...hostProjects.filter(isOpen)],
        doc.projects,
      ),
    }),
  );
};

/**
 * A project the host refused because it already has one at that path: the
 * host's project (`keptRow`, as the host has it) takes the refused one's
 * place, open or closed, with what this window showed in it, its chats and
 * its draft. Any other copy of the kept project in the document goes.
 */
export const adoptProject = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  hostId: string,
  refusedId: string,
  keptRow: Record<string, unknown> & { id: string },
): WorkspaceRemoval => {
  const keptId = keptRow.id;
  const refused = allProjectsOf(doc).find(
    (project) => project.id === refusedId,
  );
  if (!refused || keptId === refusedId) {
    return removalBetween(doc, doc);
  }

  const adopted: unknown = {
    ...refused,
    ...withHost(keptRow, hostId),
    id: keptId,
    lastUsedAt: refused.lastUsedAt,
    ui: refused.ui,
  };
  const swap = (projects: ProjectConfig[]): unknown[] =>
    projects.flatMap((project) =>
      project.id === refusedId
        ? [adopted]
        : project.id === keptId
          ? []
          : [project],
    );

  const { [refusedId]: draftChatId = null, ...draftChatIdByProject } =
    doc.draftChatIdByProject;
  const prevLast = doc.lastActiveProjectIdByHost ?? {};
  const hasRefusedLast = Object.values(prevLast).includes(refusedId);
  const lastActiveProjectIdByHost = hasRefusedLast
    ? Object.fromEntries(
        Object.entries(prevLast).map(([host, id]) => [
          host,
          id === refusedId ? keptId : id,
        ]),
      )
    : prevLast;
  return removalBetween(
    doc,
    settleRaw(
      {
        ...doc,
        activeProjectId:
          doc.activeProjectId === refusedId ? keptId : doc.activeProjectId,
        draftChatIdByProject: {
          ...draftChatIdByProject,
          ...(draftChatId ? { [keptId]: draftChatId } : {}),
        },
        lastActiveProjectIdByHost,
      },
      settings,
      {
        // Its chats go with it: the host refused them along with it.
        chats: doc.chats.map((chat) =>
          chat.projectId === refusedId ? { ...chat, projectId: keptId } : chat,
        ),
        closedProjects: swap(doc.closedProjects),
        projects: swap(doc.projects),
      },
    ),
  );
};

// ---------------------------------------------------------------------------
// Chats
// ---------------------------------------------------------------------------

/**
 * Shows a fresh chat alone in the project. The project's draft (an empty
 * chat from an earlier `addChat`) is shown again instead of a new one being
 * created, unless `forceNew`.
 */
export const addChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  options: { forceNew?: boolean; title?: string } = {},
): { doc: WorkspaceDocument; chatId: string | null } => {
  const project = doc.projects.find((item) => item.id === projectId);
  if (!project) {
    return { chatId: null, doc };
  }

  const draftChatId = doc.draftChatIdByProject[projectId] ?? null;
  if (
    !options.forceNew &&
    draftChatId &&
    doc.chats.some(
      (chat) => chat.id === draftChatId && isLiveChatOf(chat, projectId),
    )
  ) {
    return {
      chatId: draftChatId,
      doc: settle(
        {
          ...doc,
          activeProjectId: projectId,
          projects: updateUi(doc.projects, projectId, (ui) =>
            showOnly(ui, draftChatId),
          ),
        },
        settings,
      ),
    };
  }

  const chat = createDefaultChatConfig(project, settings, {
    title: options.title,
  });
  return {
    chatId: chat.id,
    doc: settle(
      {
        ...doc,
        activeProjectId: projectId,
        chats: [...doc.chats, chat],
        closedProjects: doc.closedProjects,
        draftChatIdByProject: {
          ...doc.draftChatIdByProject,
          [projectId]: chat.id,
        },
        messagesByChatId: { ...doc.messagesByChatId, [chat.id]: [] },
        projects: updateUi(doc.projects, projectId, (ui) =>
          showOnly(ui, chat.id),
        ),
      },
      settings,
    ),
  };
};

/** Opens a fresh chat in a new column beside the project's open chats. */
export const addChatBeside = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
): { doc: WorkspaceDocument; chatId: string | null } => {
  const project = doc.projects.find((item) => item.id === projectId);
  if (!project) {
    return { chatId: null, doc };
  }

  const chat = createDefaultChatConfig(project, settings);
  return {
    chatId: chat.id,
    doc: settle(
      {
        ...doc,
        activeProjectId: projectId,
        chats: [...doc.chats, chat],
        closedProjects: doc.closedProjects,
        draftChatIdByProject: {
          ...doc.draftChatIdByProject,
          [projectId]: chat.id,
        },
        messagesByChatId: { ...doc.messagesByChatId, [chat.id]: [] },
        projects: updateUi(doc.projects, projectId, (ui) => ({
          ...ui,
          activeChatId: chat.id,
          multiChat: true,
          openChatIds: [...ui.openChatIds, chat.id],
        })),
      },
      settings,
    ),
  };
};

/**
 * Adds a chat branched from `sourceChatId`, with its transcript, and shows
 * it: beside the source in multi-chat, alone otherwise.
 */
export const branchChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  { chat, messages }: SeededChat,
  sourceChatId: string,
): WorkspaceDocument =>
  settle(
    {
      ...doc,
      activeProjectId: chat.projectId,
      chats: [...doc.chats, chat],
      messagesByChatId: { ...doc.messagesByChatId, [chat.id]: messages },
      projects: updateUi(doc.projects, chat.projectId, (ui) => {
        if (!ui.multiChat) {
          return showOnly(ui, chat.id);
        }
        const sourceIndex = ui.openChatIds.indexOf(sourceChatId);
        const insertAt =
          sourceIndex >= 0 ? sourceIndex + 1 : ui.openChatIds.length;
        return {
          ...ui,
          activeChatId: chat.id,
          openChatIds: [
            ...ui.openChatIds.slice(0, insertAt),
            chat.id,
            ...ui.openChatIds.slice(insertAt),
          ],
        };
      }),
    },
    settings,
  );

/**
 * Makes `chatId` the project's active chat (revealing it in multi-chat). An
 * id that is not a live chat of the project falls back to the first one.
 */
export const focusChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  chatId: string | null,
): WorkspaceDocument =>
  settle(
    {
      ...doc,
      projects: updateUi(doc.projects, projectId, (ui) => ({
        ...ui,
        activeChatId: chatId,
      })),
    },
    settings,
  );

export type ChatReveal = "search" | "standalone" | "open" | "bot";

/**
 * Search and the Chats tab may restore a Chat. Notifications, history, and
 * Bot reveals visit live Chats (with `"bot"` reaching closed Bot projects).
 */
export const chatDestination = (
  doc: WorkspaceDocument,
  chatId: string,
  intent: ChatReveal,
) => {
  const chat = doc.chats.find((item) => item.id === chatId);
  if (
    !chat ||
    ((intent === "open" || intent === "bot") && chat.deletedAt !== null)
  )
    return null;
  const open = doc.projects.find((item) => item.id === chat.projectId);
  const project =
    open ??
    (intent !== "open" &&
      doc.closedProjects.find((item) => item.id === chat.projectId));
  if (
    !project ||
    (intent === "standalone" && !isStandaloneChatProject(project)) ||
    (intent === "bot" && !isBotProject(project))
  )
    return null;
  return { chat, project, open: Boolean(open) };
};

/** Select both IDs in the same published document, after any Host reach. */
export const revealChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  target: NonNullable<ReturnType<typeof chatDestination>>,
  keepOpen?: ReadonlySet<string>,
) => {
  const { chat, project, open } = target;
  let next =
    chat.deletedAt === null ? doc : restoreChats(doc, settings, [chat.id]);
  if (project.standalone || !open) {
    const options = { hostId: getProjectHostId(project), keepOpen };
    const opened = project.standalone
      ? openStandaloneProject(
          next,
          settings,
          project.path,
          options,
          project.standalone.kind,
        )
      : openProject(next, settings, project.path, options);
    next = opened.doc;
  } else if (next.activeProjectId !== project.id) {
    next = activateProject(next, project.id);
  }
  return removalBetween(doc, focusChat(next, settings, project.id, chat.id));
};

/**
 * Switches a project between one chat at a time and chats side by side.
 * Only a Project opened as a folder has chats side by side.
 */
export const toggleMultiChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
): WorkspaceDocument =>
  !isOrdinaryProject(doc.projects.find((project) => project.id === projectId))
    ? doc
    : settle(
        {
          ...doc,
          projects: updateUi(doc.projects, projectId, (ui) => {
            const multiChat = !ui.multiChat;
            return {
              ...ui,
              activeChatId: ui.activeChatId ?? ui.openChatIds[0] ?? null,
              chatColumnWidths: multiChat ? ui.chatColumnWidths : {},
              multiChat,
            };
          }),
        },
        settings,
      );

/** Archives a chat and the delegated tasks nested beneath it in history. */
export const deleteChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  chatId: string,
): WorkspaceRemoval => {
  if (!doc.chats.some((chat) => chat.id === chatId)) {
    return removalBetween(doc, doc);
  }

  const children = new Map<string, string[]>();
  for (const chat of doc.chats) {
    if (!chat.delegatedByChatId) continue;
    const siblings = children.get(chat.delegatedByChatId);
    if (siblings) siblings.push(chat.id);
    else children.set(chat.delegatedByChatId, [chat.id]);
  }

  const chatIds = new Set([chatId]);
  for (const id of chatIds) {
    for (const child of children.get(id) ?? []) chatIds.add(child);
  }
  return archiveChats(doc, settings, chatIds);
};

/** Soft-deletes the selected chats, settling focus once for the whole batch. */
export const archiveChats = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  chatIds: ReadonlySet<string>,
): WorkspaceRemoval => {
  const deletedAt = new Date().toISOString();
  const draftChatIdByProject = { ...doc.draftChatIdByProject };
  const chats = doc.chats.map((chat) => {
    if (!chatIds.has(chat.id) || chat.deletedAt !== null) return chat;
    if (draftChatIdByProject[chat.projectId] === chat.id)
      draftChatIdByProject[chat.projectId] = null;
    return { ...chat, deletedAt };
  });
  const closeColumns = (project: ProjectConfig) => {
    const ui = withoutOpenChats(project.ui, chatIds);
    return ui === project.ui ? project : { ...project, ui };
  };
  return removalBetween(
    doc,
    settle(
      {
        ...doc,
        chats,
        closedProjects: doc.closedProjects.map(closeColumns),
        draftChatIdByProject,
        projects: doc.projects.map(closeColumns),
      },
      settings,
    ),
  );
};

/**
 * Closes a chat's column in side-by-side chats; the chat itself stays. The
 * last open column cannot be closed.
 */
export const closeChatColumn = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  chatId: string,
): WorkspaceDocument => {
  const project = doc.projects.find((item) => item.id === projectId);
  if (
    !project ||
    project.ui.openChatIds.length <= 1 ||
    !project.ui.openChatIds.includes(chatId)
  ) {
    return doc;
  }
  return settle(
    {
      ...doc,
      projects: updateUi(doc.projects, projectId, (ui) =>
        withoutOpenChats(ui, new Set([chatId])),
      ),
    },
    settings,
  );
};

/** Moves an open chat's column from one position to another. */
export const reorderChatColumns = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  fromIndex: number,
  toIndex: number,
): WorkspaceDocument => {
  const project = doc.projects.find((item) => item.id === projectId);
  const count = project?.ui.openChatIds.length ?? 0;
  if (
    !project ||
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= count ||
    toIndex >= count
  ) {
    return doc;
  }
  return settle(
    {
      ...doc,
      projects: updateUi(doc.projects, projectId, (ui) => {
        const openChatIds = [...ui.openChatIds];
        const [moved] = openChatIds.splice(fromIndex, 1);
        if (moved !== undefined) openChatIds.splice(toIndex, 0, moved);
        return { ...ui, openChatIds };
      }),
    },
    settings,
  );
};

/** Sets the widths of a project's chat columns; only open chats keep one. */
export const setChatColumnWidths = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  widths: Record<string, number>,
): WorkspaceDocument =>
  settle(
    {
      ...doc,
      projects: updateUi(doc.projects, projectId, (ui) => ({
        ...ui,
        chatColumnWidths: widths,
      })),
    },
    settings,
  );

/**
 * The standalone chat projects that purging `chatIds` leaves without a
 * chat: they are removed with them, and their chat folders go too.
 */
export const standaloneProjectsEmptiedBy = (
  doc: Pick<WorkspaceDocument, "chats" | "closedProjects" | "projects">,
  chatIds: ReadonlySet<string>,
): ProjectConfig[] => {
  const affected = new Set(
    doc.chats
      .filter((chat) => chatIds.has(chat.id))
      .map((chat) => chat.projectId),
  );
  const kept = new Set(
    doc.chats
      .filter((chat) => !chatIds.has(chat.id))
      .map((chat) => chat.projectId),
  );
  return [...doc.projects, ...doc.closedProjects].filter(
    (project) =>
      isStandaloneChatProject(project) &&
      affected.has(project.id) &&
      !kept.has(project.id),
  );
};

/** Purges chats and transcripts, and standalone projects that lost their last chat. */
export const removeChats = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  chatIds: Iterable<string>,
): WorkspaceRemoval => {
  const removed = new Set(chatIds);
  const removedChats = doc.chats.filter((chat) => removed.has(chat.id));
  if (removedChats.length === 0) {
    return removalBetween(doc, doc);
  }

  const messagesByChatId = { ...doc.messagesByChatId };
  const draftChatIdByProject = { ...doc.draftChatIdByProject };
  for (const chat of removedChats) {
    delete messagesByChatId[chat.id];
    if (draftChatIdByProject[chat.projectId] === chat.id) {
      draftChatIdByProject[chat.projectId] = null;
    }
  }

  const chats = doc.chats.filter((chat) => !removed.has(chat.id));
  const next = { ...doc, chats, draftChatIdByProject, messagesByChatId };
  const emptied = new Set(
    standaloneProjectsEmptiedBy(doc, removed).map((project) => project.id),
  );
  // Purge before settling so an emptied standalone project gets no new draft.
  return removalBetween(
    doc,
    settle(emptied.size ? withoutProjects(next, emptied) : next, settings),
  );
};

/** Brings soft-deleted chats back. */
export const restoreChats = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  chatIds: Iterable<string>,
): WorkspaceDocument => {
  const restored = new Set(chatIds);
  return settle(
    {
      ...doc,
      chats: doc.chats.map((chat) =>
        restored.has(chat.id) ? { ...chat, deletedAt: null } : chat,
      ),
    },
    settings,
  );
};
