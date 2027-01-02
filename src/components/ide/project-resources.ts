/**
 * The client's project resources (src/lib/project-resource-cache.ts) over
 * the Route client: what each kind reads, which group of refresh keys
 * keeps it fresh, and the React hook panels read them through.
 *
 * The store's refresh keys stay the one freshness signal: whatever bumps
 * `projectGitRefreshKeys` or `projectFilesRefreshKeys` invalidates that
 * project's git or file resources here. No panel reads a refresh key to
 * decide when to fetch.
 */

import { normalizePathForCompare } from "@dream/protocol/change-path.js";
import {
  narrowGitStatus,
  SUMMARY_GIT_STATUS_DETAIL,
} from "@dream/protocol/git-changes.js";
import type {
  CollectionHistoryResponse,
  ProjectFileReadResponse,
  ProjectFilesResponse,
} from "@dream/protocol/types/project-files.js";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { type ApiRequestOf, apiClient } from "@/lib/api-client";
import {
  createProjectResourceCache,
  type ProjectScope,
  projectScope,
  type ResourceGroup,
  type ResourceKey,
  type ResourceParams,
  type ResourceSnapshot,
  type ResourceSpec,
} from "@/lib/project-resource-cache";
import type {
  ProjectConfig,
  ProjectGitBranchesResponse,
  ProjectGitChangeStatus,
  ProjectGitDiffResponse,
  ProjectGitLogResponse,
  ProjectGitStatusEntry,
  ProjectGitStatusResponse,
  ProjectGitWorktreesResponse,
} from "@/types/ide";
import { normalizeProjectPathKey } from "./ide-state";
import { useIdeStore } from "./ide-store";
import { loadCollectionCover } from "./imagine/collection-files";
import type { PullRequestContext } from "./pull-requests/api";
import { forgetCommitMessages } from "./recent-commit-messages";

export type ProjectGitStatusDetail = "full" | "summary";

export interface DirectoryFiles {
  /** A deletion can be confirmed before the first directory read finishes. */
  listed?: ReadonlySet<string>;
  removed?: ReadonlySet<string>;
}

const hostOptions = (_key: ResourceKey) => ({});

const specs = {
  gitStatus: {
    group: "git",
    load: async (key) => {
      const detail = key.params?.detail === "summary" ? "summary" : "full";
      const status = await apiClient.gitStatus(
        { detail, projectPath: key.projectPath },
        hostOptions(key),
      );
      // Summary reads omit untracked files, so only a full read can
      // establish that the previous commit draft no longer applies.
      if (detail === "full" && status.changes.length === 0) {
        forgetCommitMessages(key.projectPath, status.branch);
      }
      return status;
    },
    serves: (have, want) => have.detail === "full" && want.detail === "summary",
    // The narrowing the host makes for a summary read (git-changes.js).
    serve: (status) => narrowGitStatus(status, SUMMARY_GIT_STATUS_DETAIL),
  } satisfies ResourceSpec<ProjectGitStatusResponse>,
  gitBranches: {
    group: "git",
    load: (key) =>
      apiClient.gitBranches({ projectPath: key.projectPath }, hostOptions(key)),
  } satisfies ResourceSpec<ProjectGitBranchesResponse>,
  gitWorktrees: {
    group: "git",
    load: (key) =>
      apiClient.gitWorktrees(
        { projectPath: key.projectPath },
        hostOptions(key),
      ),
  } satisfies ResourceSpec<ProjectGitWorktreesResponse>,
  gitDiff: {
    group: "git",
    // A panel asks for one per expanded file; each is a git process on the
    // host, so expanding many files at once reads them a few at a time.
    maxConcurrentLoads: 4,
    load: (key) =>
      apiClient.gitDiff(
        {
          filePath: String(key.params?.filePath),
          previousPath:
            typeof key.params?.previousPath === "string"
              ? key.params.previousPath
              : null,
          projectPath: key.projectPath,
          status: key.params?.status as ProjectGitChangeStatus,
        },
        hostOptions(key),
      ),
  } satisfies ResourceSpec<ProjectGitDiffResponse>,
  gitLog: {
    group: "git",
    load: (key) =>
      apiClient.gitLog(
        {
          limit: Number(key.params?.limit ?? 100),
          projectPath: key.projectPath,
          skip: 0,
        },
        hostOptions(key),
      ),
  } satisfies ResourceSpec<ProjectGitLogResponse>,
  pullRequestContext: {
    group: "git",
    // Branches and pushes change it; a write burst does not. A refresh
    // inside this window keeps the answer unless asked for explicitly.
    minAgeMs: 15_000,
    load: async (key) =>
      (await apiClient.codePullRequests(
        { action: "context", projectPath: key.projectPath },
        hostOptions(key),
      )) as PullRequestContext,
  } satisfies ResourceSpec<PullRequestContext>,
  pullRequestRead: {
    group: "git",
    load: (key) =>
      apiClient.codePullRequests(
        {
          ...key.params,
          action: key.params
            ?.action as ApiRequestOf<"codePullRequests">["action"],
          projectPath: key.projectPath,
        },
        hostOptions(key),
      ),
  } satisfies ResourceSpec,
  projectFiles: {
    group: "files",
    // The files under `directory` (the whole project when none), by their
    // paths in the project.
    load: (key) =>
      apiClient.projectFiles(
        {
          directory: String(key.params?.directory ?? "."),
          maxResults: Number(key.params?.maxResults ?? 2000),
          order: key.params?.order === "newest" ? "newest" : "path",
          projectPath: key.projectPath,
        },
        hostOptions(key),
      ),
    // The host walks in a fixed order and stops at the limit, so a longer
    // list of the same directory begins with every shorter one.
    serves: (have, want) =>
      (have.directory ?? ".") === (want.directory ?? ".") &&
      have.order === want.order &&
      Number(have.maxResults) >= Number(want.maxResults),
    serve: (payload, want) => {
      const files = payload.files.slice(0, Number(want.maxResults));
      return { count: files.length, files };
    },
  } satisfies ResourceSpec<ProjectFilesResponse>,
  // A complete directory, shared by references to files in it. Recursive
  // projectFiles listings can be truncated or skip ignored files.
  directoryFiles: {
    group: "files",
    load: async (key): Promise<DirectoryFiles> => {
      const { entries } = await apiClient.projectDirectory(
        {
          directory: String(key.params?.directory ?? "."),
          projectPath: key.projectPath,
        },
        hostOptions(key),
      );
      return { listed: new Set(entries.map((entry) => entry.path)) };
    },
  } satisfies ResourceSpec<DirectoryFiles>,
  collectionCover: {
    group: "files",
    maxConcurrentLoads: 3,
    load: (key) => loadCollectionCover(key.projectPath),
  } satisfies ResourceSpec<string | null>,
  collectionHistory: {
    group: "files",
    load: (key) =>
      apiClient.collectionHistory(
        {
          projectId: String(key.params?.projectId),
          projectPath: key.projectPath,
        },
        hostOptions(key),
      ),
  } satisfies ResourceSpec<CollectionHistoryResponse>,
  projectFileText: {
    group: "files",
    // One file's text, for a view that shows it (not the editor, which
    // keeps its own copy while it is edited).
    load: (key) =>
      apiClient.readProjectFile(
        {
          filePath: String(key.params?.filePath),
          projectPath: key.projectPath,
        },
        hostOptions(key),
      ),
  } satisfies ResourceSpec<ProjectFileReadResponse>,
};

export type ProjectResourceKind = keyof typeof specs;

type ResourceData = {
  [Kind in ProjectResourceKind]: Awaited<
    ReturnType<(typeof specs)[Kind]["load"]>
  >;
};

const REFRESH_KEYS = {
  files: "projectFilesRefreshKeys",
  git: "projectGitRefreshKeys",
} as const;

/** Cached scope -> projectId index rebuilt only when project lists change. */
let cachedOpenProjects: readonly ProjectConfig[] | null = null;
let cachedClosedProjects: readonly ProjectConfig[] | null = null;
let projectIdByScopeKey = new Map<string, string>();
let projectById = new Map<string, ProjectConfig>();

const scopeLookupKey = (projectPath: string) =>
  `${normalizeProjectPathKey(projectPath)}`;

const syncProjectIndexes = () => {
  const { projects, closedProjects } = useIdeStore.getState();
  if (
    projects === cachedOpenProjects &&
    closedProjects === cachedClosedProjects
  ) {
    return;
  }
  cachedOpenProjects = projects;
  cachedClosedProjects = closedProjects;
  const nextScopeMap = new Map<string, string>();
  const nextIdMap = new Map<string, ProjectConfig>();
  for (const project of projects) {
    nextIdMap.set(project.id, project);
    nextScopeMap.set(scopeLookupKey(project.path), project.id);
  }
  for (const project of closedProjects) {
    nextIdMap.set(project.id, project);
    const key = scopeLookupKey(project.path);
    if (!nextScopeMap.has(key)) nextScopeMap.set(key, project.id);
  }
  projectIdByScopeKey = nextScopeMap;
  projectById = nextIdMap;
};

/** The store's project at `scope`, open or closed. */
const findProjectId = (scope: ProjectScope) => {
  syncProjectIndexes();
  return projectIdByScopeKey.get(scopeLookupKey(scope.projectPath)) ?? null;
};

const getVersion = (scope: ProjectScope, group: ResourceGroup) => {
  const projectId = findProjectId(scope);
  return projectId
    ? (useIdeStore.getState()[REFRESH_KEYS[group]][projectId] ?? 0)
    : 0;
};

export const projectResources = createProjectResourceCache({
  getVersion,
  specs,
});

// A bumped refresh key invalidates that project's resources of its group,
// and closing a project drops its unsubscribed cached payloads.
// Started on first use, not at import: the store may still be loading then.
let watching = false;
const watchRefreshKeys = () => {
  if (watching) return;
  watching = true;
  useIdeStore.subscribe((state, previous) => {
    if (
      state.projects !== previous.projects ||
      state.closedProjects !== previous.closedProjects
    ) {
      syncProjectIndexes();
      const open = new Set(state.projects.map((project) => project.id));
      const changed = (project: ProjectConfig) => {
        const next = projectById.get(project.id);
        // A previously visited directory may still have cached answers at
        // this same project's refresh version, even on hidden panels.
        if (next && next.path !== project.path) {
          projectResources.expireScope(projectScope(next));
          return true;
        }
        return false;
      };
      for (const project of previous.projects) {
        if (changed(project) || !open.has(project.id))
          projectResources.dropScope(projectScope(project));
      }
      if (state.closedProjects !== previous.closedProjects)
        previous.closedProjects.forEach(changed);
    }
    for (const group of ["git", "files"] as const) {
      const keys = state[REFRESH_KEYS[group]];
      const previousKeys = previous[REFRESH_KEYS[group]];
      if (keys === previousKeys) continue;
      syncProjectIndexes();
      for (const [projectId, version] of Object.entries(keys)) {
        if (previousKeys[projectId] === version) continue;
        const project = projectById.get(projectId);
        if (!project) continue;
        projectResources.invalidate(projectScope(project), group);
      }
    }
  });
};

/**
 * A resource's key. A caller that knows its Project names its Host
 * (`projectScope`); without one the Host is guessed from the path, which is
 * only for callers that have nothing but a path.
 */
export const projectResourceKey = <Kind extends ProjectResourceKind>(
  kind: Kind,
  projectPath: string,
  { params }: { params?: ResourceParams } = {},
): ResourceKey<Kind> => ({
  kind,
  params,
  projectPath,
});

/**
 * The key of one changed file's diff, as the git status reported the file:
 * its path, its status, and the path it had before a rename or copy.
 */
export const gitDiffResourceKey = (
  projectPath: string,
  change: Pick<ProjectGitStatusEntry, "path" | "previousPath" | "status">,
) =>
  projectResourceKey("gitDiff", projectPath, {
    params: {
      filePath: change.path,
      status: change.status,
      ...(change.previousPath ? { previousPath: change.previousPath } : {}),
    },
  });

/** Reads a resource outside React (shared and cached like the hook). */
export const readProjectResource = <Kind extends ProjectResourceKind>(
  key: ResourceKey<Kind>,
  options?: { force?: boolean },
) => {
  watchRefreshKeys();
  return projectResources.read<ResourceData[Kind]>(key, options);
};

/** Resolve a tool's write against one Project, even if focus changes during
 * the status read. Share its diff (including rename metadata) with Changes. */
export async function readProjectFileDiff(
  { projectPath }: ProjectScope,
  filePath: string,
  fallbackStatus: ProjectGitChangeStatus,
  signal: AbortSignal,
) {
  const status = await readProjectResource(
    projectResourceKey("gitStatus", projectPath, {
      params: { detail: "full" },
    }),
  );
  signal.throwIfAborted();
  const target = normalizePathForCompare(filePath);
  const change = status.changes.find(
    (entry) => normalizePathForCompare(entry.path) === target,
  );
  return readProjectResource(
    gitDiffResourceKey(
      projectPath,
      change ?? { path: filePath, previousPath: null, status: fallbackStatus },
    ),
  );
}

const IDLE_SNAPSHOT: ResourceSnapshot<never> = {
  data: undefined,
  error: undefined,
  fresh: false,
  loading: false,
  version: null,
};

/** Subscribes outside React, with the same refresh-key watcher as the hook. */
export const subscribeProjectResource = (
  key: ResourceKey<ProjectResourceKind>,
  listener: () => void,
  active = true,
) => {
  watchRefreshKeys();
  return projectResources.subscribe(key, listener, active);
};

/**
 * Whether the readers beneath are on screen. A Project's workspace says so
 * for everything in it (`ProjectResourcesShown`), so no reader in a project
 * in the background, or under Settings, is read until its project is shown,
 * whatever it asks. A refresh key moving for such a project costs nothing
 * until then. Outside any workspace, readers are shown.
 */
const ResourcesShownContext = createContext(true);
export const ProjectResourcesShown = ResourcesShownContext.Provider;

/** Whether this reader's project is on screen (see ProjectResourcesShown). */
export const useProjectResourcesShown = () => useContext(ResourcesShownContext);

/**
 * Follows one project resource. It is read, and read again when the
 * project's refresh key moves, only while its project is shown and
 * `active` (a tab, a menu, a sidebar of it being open). A hidden reader
 * keeps the last data it had.
 */
export const useProjectResource = <Kind extends ProjectResourceKind>(
  key: ResourceKey<Kind> | null,
  { active: wanted = true }: { active?: boolean } = {},
) => {
  const shown = useProjectResourcesShown();
  const active = wanted && shown;
  const id = key ? JSON.stringify(key) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is compared by value.
  const stableKey = useMemo(() => key, [id]);
  const activeRef = useRef(active);
  activeRef.current = active;
  const subscriptionRef = useRef<{
    setActive: (active: boolean) => void;
  } | null>(null);

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!stableKey) return () => {};
      const subscription = subscribeProjectResource(
        stableKey,
        listener,
        activeRef.current,
      );
      subscriptionRef.current = subscription;
      return () => {
        subscription.unsubscribe();
        if (subscriptionRef.current === subscription) {
          subscriptionRef.current = null;
        }
      };
    },
    [stableKey],
  );
  const getSnapshot = useCallback(
    () =>
      stableKey
        ? (projectResources.snapshot(stableKey) as ResourceSnapshot<
            ResourceData[Kind]
          >)
        : (IDLE_SNAPSHOT as ResourceSnapshot<ResourceData[Kind]>),
    [stableKey],
  );
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    subscriptionRef.current?.setActive(active);
  }, [active]);

  const refresh = useCallback(
    () =>
      stableKey
        ? projectResources.read<ResourceData[Kind]>(stableKey, { force: true })
        : Promise.resolve(undefined),
    [stableKey],
  );

  return { ...snapshot, refresh };
};
