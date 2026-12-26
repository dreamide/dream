import {
  chatsByProjectOf,
  projectDirectoryKey,
} from "@dream/desktop-shared/persisted-state-codec.js";
import {
  getProjectHostId,
  LOCAL_HOST_ID,
} from "@dream/protocol/catalog-entries.js";
import { createProjectConfig } from "@/lib/ide-defaults";
import type {
  AppSettings,
  ProjectConfig,
  ProjectWorktreeInfo,
} from "@/types/ide";
import {
  isOrdinaryProject,
  isProjectOnHost,
  isStandaloneChatProject,
  lastUsedOrdinaryProject,
  shownStandaloneChatProject,
} from "../project-kind";
import {
  allProjectsOf,
  defaultsFor,
  directoryOf,
  nextOpenProjectOnHost,
  pruneOrphans,
  removalBetween,
  replaceProject,
  type SeededChat,
  settle,
  showOnly,
  type WorkspaceDocument,
  type WorkspaceRemoval,
} from "./workspace-invariants";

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
   * shown: busy standalone chats (a turn running or waiting, a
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
  // ones of its kind, except those in `keepOpen`: the Chats view stands for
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
      project = withWorktree(
        createProjectConfig(path, defaultsFor(doc, settings, hostId)),
      );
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

type StandaloneKind = NonNullable<ProjectConfig["standalone"]>["kind"];

/**
 * Shows the standalone project at `path` on `hostId`, opening it (or
 * creating it with `create`), and closes every other open standalone
 * project of its kind except those in `keepOpen`: the Chats view stands for
 * the one shown, and busy standalone chats keep working unshown until a
 * later switch finds them idle.
 */
export const openStandaloneProject = (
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
  return openProject(next, defaultsFor(doc, settings, hostId), path, options);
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
 * The standalone project on `hostId`, open or closed, whose only chat is
 * still empty: "New chat" shows it again rather than making another folder.
 */
export const findStandaloneDraft = (
  doc: WorkspaceDocument,
  hostId: string,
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
        (doc.messagesByChatId[chat.id]?.length ?? 0) === 0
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
 * From the new-project page or Chats view, Next lands on the first tab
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

export const withoutProjects = (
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
