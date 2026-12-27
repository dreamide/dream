// The client's project resources over the real store and a mocked Route
// client: a bumped refresh key is what makes a shown resource read again,
// readers share, and a summary status is the full one narrowed.
import assert from "node:assert/strict";
import {
  narrowGitStatus,
  SUMMARY_GIT_STATUS_DETAIL,
} from "@dream/protocol/git-changes.js";
import { beforeEach, test, vi } from "vitest";
import { createProjectConfig, DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import { projectScope } from "@/lib/project-resource-cache";
import type { ProjectGitStatusResponse } from "@/types/ide";

const api = vi.hoisted(() => ({
  gitBranches: vi.fn(),
  gitDiff: vi.fn(),
  gitStatus: vi.fn(),
  gitCommitMessage: vi.fn(),
  projectFiles: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiClient: { ...actual.apiClient, ...api } };
});

const { useIdeStore } = await import("./ide-store");
const {
  gitDiffResourceKey,
  projectResourceKey,
  projectResources,
  readProjectResource,
} = await import("./project-resources");

const PROJECT_PATH = "/work/app";

const narrowToSummary = (status: ProjectGitStatusResponse) =>
  narrowGitStatus(status, SUMMARY_GIT_STATUS_DETAIL);

const fullStatus = (): ProjectGitStatusResponse => ({
  addedLines: 5,
  aheadCount: 1,
  baseBranch: "main",
  behindCount: 0,
  branch: "main",
  changes: [
    {
      addedLines: 3,
      path: "src/app.ts",
      previousPath: null,
      removedLines: 1,
      staged: false,
      status: "modified",
      unstaged: true,
    },
    {
      addedLines: 2,
      path: "notes.txt",
      previousPath: null,
      removedLines: 0,
      staged: false,
      status: "untracked",
      unstaged: true,
    },
  ],
  fileCount: 2,
  hasStagedChanges: false,
  hasUnstagedChanges: true,
  isRepo: true,
  remoteName: "origin",
  removedLines: 1,
  repoRoot: PROJECT_PATH,
  stagedCount: 0,
  unstagedCount: 2,
  upstreamBranch: "origin/main",
});

let projectId = "";
beforeEach(() => {
  projectResources.clear();
  for (const mock of Object.values(api)) mock.mockReset();
  api.gitStatus.mockImplementation(async () => fullStatus());
  api.projectFiles.mockImplementation(async ({ maxResults }) => {
    const files = ["a.ts", "b.ts", "c.ts"].slice(0, maxResults);
    return { count: files.length, files };
  });
  const project = createProjectConfig(PROJECT_PATH, DEFAULT_SETTINGS);
  projectId = project.id;
  useIdeStore.setState({
    activeProjectId: null,
    closedProjects: [],
    projectFilesRefreshKeys: {},
    projectGitRefreshKeys: {},
    projects: [project],
  });
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const statusKey = (detail: "full" | "summary") =>
  projectResourceKey("gitStatus", PROJECT_PATH, { params: { detail } });

test("returning to a folder refreshes hidden git and file resources at the same version", async () => {
  const git = statusKey("full");
  const files = projectResourceKey("projectFiles", PROJECT_PATH, {
    params: { maxResults: 20 },
  });
  const read = () =>
    Promise.all([readProjectResource(git), readProjectResource(files)]);
  await read();
  const subscriptions = [git, files].map((key) =>
    projectResources.subscribe(key, () => {}, false),
  );
  try {
    for (const path of ["/work/other", PROJECT_PATH]) {
      useIdeStore
        .getState()
        .updateProject(projectId, (project) => ({ ...project, path }));
    }
    await read();
    assert.equal(api.gitStatus.mock.calls.length, 2);
    assert.equal(api.projectFiles.mock.calls.length, 2);
  } finally {
    for (const subscription of subscriptions) subscription.unsubscribe();
  }
});

test("readers at one refresh share a read; a bump makes the next read again", async () => {
  await Promise.all([
    readProjectResource(statusKey("full")),
    readProjectResource(statusKey("full")),
    readProjectResource(statusKey("summary")),
  ]);
  assert.equal(api.gitStatus.mock.calls.length, 1);

  await readProjectResource(statusKey("full"));
  assert.equal(api.gitStatus.mock.calls.length, 1);

  useIdeStore.getState().bumpProjectGitRefreshKey(projectId);
  await readProjectResource(statusKey("full"));
  assert.equal(api.gitStatus.mock.calls.length, 2);
});

test("a bump reads again only what is being shown", async () => {
  const shown = projectResources.subscribe(statusKey("full"), () => {}, true);
  const hidden = projectResources.subscribe(
    projectResourceKey("gitBranches", PROJECT_PATH),
    () => {},
    false,
  );
  await settle();
  assert.equal(api.gitStatus.mock.calls.length, 1);
  assert.equal(api.gitBranches.mock.calls.length, 0);

  useIdeStore.getState().bumpProjectGitRefreshKey(projectId);
  await settle();

  assert.equal(api.gitStatus.mock.calls.length, 2);
  assert.equal(api.gitBranches.mock.calls.length, 0);
  shown.unsubscribe();
  hidden.unsubscribe();
});

test("a project bumped while hidden is read once, when it is shown", async () => {
  // As every reader in a background project's workspace subscribes.
  const reader = projectResources.subscribe(
    statusKey("summary"),
    () => {},
    false,
  );
  for (let bump = 0; bump < 3; bump += 1) {
    useIdeStore.getState().bumpProjectGitRefreshKey(projectId);
    await settle();
  }
  assert.equal(api.gitStatus.mock.calls.length, 0);

  reader.setActive(true);
  await settle();
  assert.equal(api.gitStatus.mock.calls.length, 1);
  assert.equal(projectResources.snapshot(statusKey("summary")).fresh, true);
  reader.unsubscribe();
});

test("a files bump leaves git resources fresh, and the reverse", async () => {
  await readProjectResource(statusKey("full"));
  const files = projectResourceKey("projectFiles", PROJECT_PATH, {
    params: { maxResults: 3 },
  });
  await readProjectResource(files);

  useIdeStore.getState().bumpProjectFilesRefreshKey(projectId);
  assert.equal(projectResources.snapshot(statusKey("full")).fresh, true);
  assert.equal(projectResources.snapshot(files).fresh, false);

  useIdeStore.getState().bumpProjectGitRefreshKey(projectId);
  assert.equal(projectResources.snapshot(statusKey("full")).fresh, false);
});

test("the composer's short list is taken from the explorer's long one", async () => {
  await readProjectResource(
    projectResourceKey("projectFiles", PROJECT_PATH, {
      params: { maxResults: 3 },
    }),
  );
  const short = await readProjectResource(
    projectResourceKey("projectFiles", PROJECT_PATH, {
      params: { maxResults: 2 },
    }),
  );

  assert.deepEqual(short, { count: 2, files: ["a.ts", "b.ts"] });
  assert.equal(api.projectFiles.mock.calls.length, 1);
});

test("a summary is the full status as the host would have narrowed it", () => {
  const summary = narrowToSummary(fullStatus());

  assert.deepEqual(
    summary.changes.map((change) => [change.path, change.addedLines]),
    [["src/app.ts", 0]],
  );
  assert.equal(summary.fileCount, 1);
  assert.equal(summary.unstagedCount, 1);
  assert.equal(summary.upstreamBranch, null);
  assert.equal(summary.aheadCount, 0);
  assert.equal(summary.branch, "main");
});

test("a file's diff is read as the status named it, once per refresh, and again after a bump", async () => {
  api.gitDiff.mockImplementation(async ({ filePath }) => ({
    diff: `diff of ${filePath}`,
    filePath,
  }));
  const renamed = gitDiffResourceKey(PROJECT_PATH, {
    path: "src/new.ts",
    previousPath: "src/old.ts",
    status: "renamed",
  });

  await Promise.all([
    readProjectResource(renamed),
    readProjectResource(renamed),
  ]);
  assert.equal(api.gitDiff.mock.calls.length, 1);
  assert.deepEqual(api.gitDiff.mock.calls[0]?.[0], {
    filePath: "src/new.ts",
    previousPath: "src/old.ts",
    projectPath: PROJECT_PATH,
    status: "renamed",
  });

  // A file without a previous path asks with none.
  await readProjectResource(
    gitDiffResourceKey(PROJECT_PATH, {
      path: "src/app.ts",
      previousPath: null,
      status: "modified",
    }),
  );
  assert.equal(api.gitDiff.mock.calls[1]?.[0].previousPath, null);

  useIdeStore.getState().bumpProjectGitRefreshKey(projectId);
  await readProjectResource(renamed);
  assert.equal(api.gitDiff.mock.calls.length, 3);
});

test("two Projects at one path on two Hosts each read and refresh on their own Host", async () => {
  const home = createProjectConfig(PROJECT_PATH, DEFAULT_SETTINGS);
  const remote = {
    ...createProjectConfig(PROJECT_PATH, DEFAULT_SETTINGS),
    hostId: "devbox",
  };
  useIdeStore.setState({
    activeProjectId: remote.id,
    projects: [home, remote],
  });
  const keyOf = (project: typeof home) => {
    const { hostId, projectPath } = projectScope(project);
    return projectResourceKey("gitStatus", projectPath, {
      hostId,
      params: { detail: "full" },
    });
  };
  // A home-host Project names no Host; its scope is still the home Host,
  // while the path alone guesses the active Project's.
  assert.equal(keyOf(home).hostId, "local");
  assert.equal(keyOf(remote).hostId, "devbox");
  assert.equal(statusKey("full").hostId, "devbox");

  await readProjectResource(keyOf(home));
  await readProjectResource(keyOf(remote));
  assert.deepEqual(
    api.gitStatus.mock.calls.map(([, options]) => options?.hostId),
    ["local", "devbox"],
  );

  // A bump of one makes only that one's resources stale.
  useIdeStore.getState().bumpProjectGitRefreshKey(home.id);
  await readProjectResource(keyOf(home));
  await readProjectResource(keyOf(remote));
  assert.deepEqual(
    api.gitStatus.mock.calls.map(([, options]) => options?.hostId),
    ["local", "devbox", "local"],
  );
});
test("a status refresh rechecks generated text when only file contents changed", async () => {
  const { cachedCommitMessage, warmProjectCommitMessage } = await import(
    "./git-generated-text"
  );
  api.gitCommitMessage
    .mockResolvedValueOnce({ commitMessage: "Enable logs" })
    .mockResolvedValueOnce({ commitMessage: "Disable logs" });
  const request = {
    hostId: "local",
    projectPath: PROJECT_PATH,
    model: "test",
    provider: "openai",
    modelSpeed: "standard",
    reasoningEffort: null,
  } as const;
  assert.equal(await warmProjectCommitMessage(request), "Enable logs");
  const { changes } = await readProjectResource(statusKey("full"));
  assert.equal(
    cachedCommitMessage({
      ...request,
      changes,
      snapshot: changes,
      includeUnstaged: true,
    }),
    "Enable logs",
  );
  useIdeStore.getState().bumpProjectGitRefreshKey(projectId);
  assert.equal(await warmProjectCommitMessage(request), "Disable logs");
  assert.equal(api.gitCommitMessage.mock.calls.length, 2);
});
