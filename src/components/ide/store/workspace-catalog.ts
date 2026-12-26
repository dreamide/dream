import {
  ensureActiveProject,
  mergeWorkspaceAndCatalog,
} from "@dream/desktop-shared/persisted-state-codec.js";
import {
  getProjectHostId,
  LOCAL_HOST_ID,
} from "@dream/protocol/catalog-entries.js";
import type {
  AppSettings,
  PersistedWorkspaceProject,
  ProjectConfig,
} from "@/types/ide";
import { shownStandaloneChatProject } from "../project-kind";
import {
  allProjectsOf,
  type CatalogChanges,
  type HostCatalog,
  isRecordWithId,
  removalBetween,
  settle,
  settleRaw,
  type WorkspaceDocument,
  type WorkspaceRemoval,
  withHost,
} from "./workspace-invariants";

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
