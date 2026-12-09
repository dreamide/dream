import type { ProjectConfig } from "@/types/ide";
import { isStandaloneChatProject } from "./project-kind";

/**
 * Number of recently visited standalone chat workspaces kept mounted at z-0
 * after closing so switching back between recent chats is instant and does not
 * tear down and re-parse their transcripts.
 */
export const STANDALONE_CHAT_KEEP_ALIVE_LIMIT = 5;

export interface UpdateRecentStandaloneChatIdsInput {
  activeProjectId: string | null;
  closedProjects: readonly ProjectConfig[];
  liveChatProjectIds: ReadonlySet<string>;
  projects: readonly ProjectConfig[];
}

/**
 * Maintains a bounded MRU list of standalone chat project IDs that still exist
 * (open or closed) with at least one live chat. Returns `current` unchanged
 * when the resulting order is identical.
 */
export const updateRecentStandaloneChatIds = (
  current: readonly string[],
  {
    activeProjectId,
    closedProjects,
    liveChatProjectIds,
    projects,
  }: UpdateRecentStandaloneChatIdsInput,
): string[] => {
  const validStandaloneIds = new Set<string>();
  for (const project of projects) {
    if (
      isStandaloneChatProject(project) &&
      liveChatProjectIds.has(project.id)
    ) {
      validStandaloneIds.add(project.id);
    }
  }
  for (const project of closedProjects) {
    if (
      isStandaloneChatProject(project) &&
      liveChatProjectIds.has(project.id)
    ) {
      validStandaloneIds.add(project.id);
    }
  }

  const next: string[] = [];
  if (activeProjectId && validStandaloneIds.has(activeProjectId)) {
    next.push(activeProjectId);
  }
  for (const id of current) {
    if (next.length >= STANDALONE_CHAT_KEEP_ALIVE_LIMIT) break;
    if (validStandaloneIds.has(id) && !next.includes(id)) {
      next.push(id);
    }
  }

  if (
    next.length === current.length &&
    next.every((id, index) => id === current[index])
  ) {
    return current as string[];
  }
  return next;
};

export interface ResolveMountedProjectsInput {
  activeProjectId: string | null;
  agentBrowserProjectIds: readonly string[];
  closedProjects: readonly ProjectConfig[];
  deferredActiveProjectId: string | null;
  projects: readonly ProjectConfig[];
  recentStandaloneChatIds: readonly string[];
  visitedProjectIds: readonly string[];
}

/**
 * Decides which `ProjectWorkspace` instances stay mounted and which project ID
 * is currently rendered on top. Kept-alive closed standalone chats stay in the
 * mounted pool so `useDeferredValue` can hold the outgoing standalone chat on
 * screen while the incoming one prepares, and returning to recent chats avoids
 * a full workspace remount.
 */
export const resolveMountedProjects = ({
  activeProjectId,
  agentBrowserProjectIds,
  closedProjects,
  deferredActiveProjectId,
  projects,
  recentStandaloneChatIds,
  visitedProjectIds,
}: ResolveMountedProjectsInput): {
  mountedProjects: ProjectConfig[];
  renderedActiveProjectId: string | null;
} => {
  const openIds = new Set(projects.map((project) => project.id));
  const recentStandaloneSet = new Set(recentStandaloneChatIds);
  const keptClosedStandalones = closedProjects.filter(
    (project) =>
      !openIds.has(project.id) &&
      isStandaloneChatProject(project) &&
      recentStandaloneSet.has(project.id),
  );

  const activeAlreadyMounted =
    activeProjectId !== null &&
    (visitedProjectIds.includes(activeProjectId) ||
      recentStandaloneChatIds.includes(activeProjectId) ||
      agentBrowserProjectIds.includes(activeProjectId));
  const deferredAvailable =
    deferredActiveProjectId !== null &&
    (openIds.has(deferredActiveProjectId) ||
      keptClosedStandalones.some(
        (project) => project.id === deferredActiveProjectId,
      ));
  // Only defer when the incoming workspace still needs a cold mount; flipping
  // z-index to an already-mounted workspace is immediate.
  const renderedActiveProjectId =
    activeProjectId !== null && !activeAlreadyMounted && deferredAvailable
      ? deferredActiveProjectId
      : activeProjectId;

  const mountedOpenIds = new Set(visitedProjectIds);
  if (renderedActiveProjectId) mountedOpenIds.add(renderedActiveProjectId);
  for (const id of recentStandaloneChatIds) mountedOpenIds.add(id);
  for (const id of agentBrowserProjectIds) mountedOpenIds.add(id);

  // Keep ordinary projects in tab order and standalone chat workspaces in stable
  // id order so moving a kept-alive standalone chat between `projects` and
  // `closedProjects` never unmounts or reorders its DOM node.
  const ordinaryMounted: ProjectConfig[] = [];
  const standaloneMounted: ProjectConfig[] = [];
  for (const project of projects) {
    if (!mountedOpenIds.has(project.id)) continue;
    if (isStandaloneChatProject(project)) {
      standaloneMounted.push(project);
    } else {
      ordinaryMounted.push(project);
    }
  }
  for (const project of keptClosedStandalones) {
    standaloneMounted.push(project);
  }
  standaloneMounted.sort((a, b) => a.id.localeCompare(b.id));

  return {
    mountedProjects: [...ordinaryMounted, ...standaloneMounted],
    renderedActiveProjectId,
  };
};
