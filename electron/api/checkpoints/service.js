/**
 * Change checkpoints.
 *
 * Every agent turn captures the project's working tree before it starts and
 * after it finishes.  Snapshots are stored as git trees inside a per-project
 * "shadow" repository that lives under Dream's userData folder, so the feature
 * works for git and non-git projects alike and never touches the user's own
 * repository.  Trees are pinned by refs (`refs/dream/<chat>/<checkpoint>/…`) so
 * garbage collection never prunes them.
 */

import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { requireHostDataDirectory } from "../../host/host-paths.js";
import { parseSingleFileDiff } from "../project-git/core.js";
import { normalizePath, resolveProjectPath } from "../project-git/files.js";

const execFileAsync = promisify(execFile);

const GIT_EXEC_MAX_BUFFER = 64 * 1024 * 1024;
const REF_NAMESPACE = "refs/dream";
const GC_AUTO_INTERVAL = 25;

const SHADOW_EXCLUDES = [
  "# Managed by Dream. Paths listed here are never captured in checkpoints.",
  ".DS_Store",
  "*.log",
  ".cache/",
  ".next/",
  ".nuxt/",
  ".output/",
  ".parcel-cache/",
  ".pnpm-store/",
  ".turbo/",
  ".venv/",
  ".vite/",
  "__pycache__/",
  "build/",
  "coverage/",
  "dist/",
  "node_modules/",
  "out/",
  "release/",
  "target/",
  "venv/",
];

const SHADOW_CONFIG = [
  ["core.bare", "false"],
  ["core.autocrlf", "false"],
  ["core.safecrlf", "false"],
  ["core.longpaths", "true"],
  ["core.filemode", "false"],
  ["core.untrackedCache", "true"],
  ["core.preloadIndex", "true"],
  ["core.quotepath", "false"],
  ["gc.auto", "0"],
];

// Written once the config above is set, so a host restart sets none of it
// again: each `git config` is its own process (about 55 ms on Windows).
const SHADOW_CONFIG_MARKER = "dream-config";
const SHADOW_CONFIG_RECORD = `${JSON.stringify(SHADOW_CONFIG)}\n`;

// How long a turn waits for its `before` snapshot before running without a
// checkpoint. A first capture of a large project is the slow one.
export const TURN_CHECKPOINT_WAIT_MS = 20_000;

// Files larger than this are left to `git add` when packing a first capture.
const PREPACK_MAX_FILE_BYTES = 32 * 1024 * 1024;

const ensuredShadowRepositories = new Set();
const projectLocks = new Map();
let finalizeCount = 0;

export class CheckpointNotFoundError extends Error {
  constructor(message = "Checkpoint not found.") {
    super(message);
    this.name = "CheckpointNotFoundError";
    /** Read by the route handler (shared/json-route.js). */
    this.httpStatus = 404;
  }
}

const getProjectKey = (projectPath) => {
  const resolved = normalizePath(path.resolve(projectPath));
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
};

export const getCheckpointsDirectory = () =>
  path.join(requireHostDataDirectory(), "checkpoints");

export const getShadowRepoDirectory = (projectPath) =>
  path.join(
    getCheckpointsDirectory(),
    createHash("sha1").update(getProjectKey(projectPath)).digest("hex"),
  );

/**
 * Moves a Project's checkpoints with its folder: they are kept per folder,
 * and their work tree is named on each command, so the store only changes
 * its name. Nothing happens when there are none, or the new folder already
 * has a store.
 * @param {string} fromPath
 * @param {string} toPath
 */
export const moveCheckpointStore = (fromPath, toPath) =>
  withProjectCheckpointLock(fromPath, async () => {
    const from = getShadowRepoDirectory(fromPath);
    const to = getShadowRepoDirectory(toPath);
    if (from === to) return false;
    ensuredShadowRepositories.delete(from);
    ensuredShadowRepositories.delete(to);
    try {
      await fs.rename(from, to);
      return true;
    } catch (error) {
      if (["ENOENT", "EEXIST", "ENOTEMPTY"].includes(error?.code)) return false;
      throw error;
    }
  });

const getGitErrorMessage = (error) => {
  if (error?.code === "ENOENT") {
    return "Git is not available on PATH.";
  }

  const stderr = typeof error?.stderr === "string" ? error.stderr.trim() : "";
  const stdout = typeof error?.stdout === "string" ? error.stdout.trim() : "";
  return stderr || stdout || error?.message || "Git command failed.";
};

const runShadowGit = async (
  projectPath,
  args,
  { allowFailure = false, encoding = "utf8" } = {},
) => {
  const shadowDir = getShadowRepoDirectory(projectPath);
  try {
    const result = await execFileAsync(
      "git",
      ["--git-dir", shadowDir, "--work-tree", projectPath, ...args],
      {
        cwd: projectPath,
        encoding,
        maxBuffer: GIT_EXEC_MAX_BUFFER,
        windowsHide: true,
      },
    );
    return { ok: true, stderr: result.stderr, stdout: result.stdout };
  } catch (error) {
    if (allowFailure) {
      return {
        error,
        ok: false,
        stderr: error?.stderr ?? "",
        stdout: error?.stdout ?? "",
      };
    }
    throw new Error(getGitErrorMessage(error));
  }
};

const runShadowGitWithInput = (projectPath, args, input) =>
  new Promise((resolve) => {
    const shadowDir = getShadowRepoDirectory(projectPath);
    const child = spawn(
      "git",
      ["--git-dir", shadowDir, "--work-tree", projectPath, ...args],
      { cwd: projectPath, windowsHide: true },
    );
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.on("error", (error) => {
      resolve({
        ok: false,
        stderr: getGitErrorMessage(error),
        stdout: "",
      });
    });
    child.on("close", (code) => {
      resolve({
        ok: code === 0,
        stderr: Buffer.concat(stderr).toString("utf8"),
        stdout: Buffer.concat(stdout).toString("utf8"),
      });
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });

export const withProjectCheckpointLock = (projectPath, task) => {
  const key = getProjectKey(projectPath);
  const previous = projectLocks.get(key) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(task);
  projectLocks.set(key, run);
  const release = () => {
    if (projectLocks.get(key) === run) {
      projectLocks.delete(key);
    }
  };
  run.then(release, release);
  return run;
};

const sanitizeRefSegment = (value) => {
  const sanitized = String(value ?? "")
    .replace(/[^A-Za-z0-9._-]/g, "_")
    .replace(/^\.+/, "")
    .replace(/\.lock$/i, "_lock");
  if (!sanitized || sanitized.includes("..")) {
    throw new Error("Invalid checkpoint identifier.");
  }
  return sanitized;
};

const getCheckpointRefPrefix = (chatId, checkpointId) =>
  `${REF_NAMESPACE}/${sanitizeRefSegment(chatId)}/${sanitizeRefSegment(checkpointId)}`;

export const ensureShadowRepository = async (projectPath) => {
  const shadowDir = getShadowRepoDirectory(projectPath);
  if (ensuredShadowRepositories.has(shadowDir)) {
    return shadowDir;
  }

  let initialized = false;
  try {
    await fs.access(path.join(shadowDir, "HEAD"));
    initialized = true;
  } catch {
    initialized = false;
  }

  if (!initialized) {
    await fs.mkdir(path.dirname(shadowDir), { recursive: true });
    try {
      await execFileAsync("git", ["init", "-q", "--bare", shadowDir], {
        windowsHide: true,
      });
    } catch (error) {
      throw new Error(getGitErrorMessage(error));
    }
  }

  const markerPath = path.join(shadowDir, SHADOW_CONFIG_MARKER);
  const configured =
    initialized &&
    (await fs.readFile(markerPath, "utf8").catch(() => null)) ===
      SHADOW_CONFIG_RECORD;
  if (!configured) {
    for (const [key, value] of SHADOW_CONFIG) {
      try {
        await execFileAsync(
          "git",
          ["--git-dir", shadowDir, "config", "--local", key, value],
          { windowsHide: true },
        );
      } catch (error) {
        throw new Error(getGitErrorMessage(error));
      }
    }
    await fs.writeFile(markerPath, SHADOW_CONFIG_RECORD, "utf8");
  }

  await fs.mkdir(path.join(shadowDir, "info"), { recursive: true });
  await fs.writeFile(
    path.join(shadowDir, "info", "exclude"),
    `${SHADOW_EXCLUDES.join("\n")}\n`,
    "utf8",
  );

  ensuredShadowRepositories.add(shadowDir);
  return shadowDir;
};

/**
 * Streams objects into the shadow repository as one pack with
 * `git fast-import`. `feed(write)` writes the import's commands; `write`
 * waits while git catches up. False when git failed.
 */
const fastImportIntoShadow = (projectPath, feed) =>
  new Promise((resolve) => {
    const child = spawn(
      "git",
      [
        "--git-dir",
        getShadowRepoDirectory(projectPath),
        // Below 100 objects fast-import would unpack them into loose files.
        "-c",
        "fastimport.unpackLimit=1",
        "fast-import",
        "--quiet",
        "--force",
      ],
      {
        cwd: projectPath,
        stdio: ["pipe", "ignore", "pipe"],
        windowsHide: true,
      },
    );
    let failed = false;
    child.on("error", () => {
      failed = true;
      resolve(false);
    });
    child.stderr.resume();
    child.stdin.on("error", () => {
      failed = true;
    });
    child.on("close", (code) => resolve(!failed && code === 0));
    const write = (chunk) =>
      failed || child.stdin.write(chunk)
        ? Promise.resolve()
        : new Promise((next) => {
            child.stdin.once("drain", next);
            child.stdin.once("close", next);
          });
    feed(write).then(
      () => child.stdin.end(),
      () => {
        failed = true;
        child.stdin.destroy();
        child.kill();
      },
    );
  });

const quoteFastImportPath = (filePath) =>
  `"${filePath.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;

/**
 * Packs the work tree's files ahead of a first `git add -A`, which would
 * otherwise write each one as its own file (a loose object): milliseconds
 * per file on Windows, 26 s for a project of 2,157 files where reading them
 * took 0.6 s. Contents go in as they are on disk, so `add` finds most of
 * them already stored and writes only what git converts (line endings
 * under `text=auto`, filters). It only adds objects: the snapshot is still
 * whatever `add` decides.
 */
const PREPACK_READ_CONCURRENCY = 16;

const prepackWorkTree = async (projectPath) => {
  const listed = await runShadowGit(
    projectPath,
    ["ls-files", "--others", "--exclude-standard", "-z"],
    { allowFailure: true },
  );
  if (!listed.ok) return;
  // A nested repository is listed as its directory, and added as one entry.
  const files = listed.stdout
    .split("\0")
    .filter((filePath) => filePath && !filePath.endsWith("/"));
  if (files.length === 0) return;
  await fastImportIntoShadow(projectPath, async (write) => {
    for (
      let offset = 0;
      offset < files.length;
      offset += PREPACK_READ_CONCURRENCY
    ) {
      const batch = files.slice(offset, offset + PREPACK_READ_CONCURRENCY);
      const blobs = await Promise.all(
        batch.map(async (filePath) => {
          const absolutePath = path.join(projectPath, filePath);
          try {
            const stats = await fs.lstat(absolutePath);
            if (!stats.isFile() || stats.size > PREPACK_MAX_FILE_BYTES) {
              return null;
            }
            return await fs.readFile(absolutePath);
          } catch {
            return null;
          }
        }),
      );
      for (const data of blobs) {
        if (!data) continue;
        await write(`blob\ndata ${data.length}\n`);
        await write(data);
        await write("\n");
      }
    }
  });
};

/**
 * Packs the trees of a first capture's index ahead of `write-tree`, which
 * would write each directory as a loose object (3.5 s for 380 directories).
 * The commit fast-import needs to build them stays on a ref of its own.
 */
const prepackIndexTrees = async (projectPath) => {
  const listed = await runShadowGit(projectPath, ["ls-files", "-s", "-z"], {
    allowFailure: true,
  });
  if (!listed.ok) return;
  const entries = listed.stdout.split("\0").filter(Boolean);
  if (entries.length === 0) return;
  await fastImportIntoShadow(projectPath, async (write) => {
    await write(
      `commit ${REF_NAMESPACE}-index/first-capture\ncommitter Dream <dream@localhost> 0 +0000\ndata 0\n`,
    );
    for (const entry of entries) {
      const tab = entry.indexOf("\t");
      const [mode, objectId] = entry.slice(0, tab).split(" ");
      await write(
        `M ${mode} ${objectId} ${quoteFastImportPath(entry.slice(tab + 1))}\n`,
      );
    }
    await write("\n");
  });
};

const snapshotWorkingTreeUnlocked = async (projectPath) => {
  const shadowDir = await ensureShadowRepository(projectPath);
  const first = await fs
    .access(path.join(shadowDir, "index"))
    .then(() => false)
    .catch(() => true);
  if (first) await prepackWorkTree(projectPath);
  await runShadowGit(projectPath, ["add", "-A", "--ignore-errors"]);
  if (first) await prepackIndexTrees(projectPath);
  const result = await runShadowGit(projectPath, ["write-tree"]);
  const tree = result.stdout.trim();
  if (!/^[0-9a-f]{40,64}$/.test(tree)) {
    throw new Error("Failed to capture the project snapshot.");
  }
  return tree;
};

export const snapshotWorkingTree = (projectPath) =>
  withProjectCheckpointLock(projectPath, () =>
    snapshotWorkingTreeUnlocked(projectPath),
  );

const readRef = async (projectPath, ref) => {
  const result = await runShadowGit(
    projectPath,
    ["rev-parse", "--verify", "--quiet", `${ref}^{tree}`],
    { allowFailure: true },
  );
  if (!result.ok) {
    return null;
  }
  const tree = result.stdout.trim();
  return tree || null;
};

const writeRef = (projectPath, ref, tree) =>
  runShadowGit(projectPath, ["update-ref", ref, tree]);

export const createCheckpoint = ({ chatId, projectPath }) =>
  withProjectCheckpointLock(projectPath, async () => {
    const checkpointId = randomUUID();
    const beforeTree = await snapshotWorkingTreeUnlocked(projectPath);
    await writeRef(
      projectPath,
      `${getCheckpointRefPrefix(chatId, checkpointId)}/before`,
      beforeTree,
    );
    return { beforeTree, checkpointId };
  });

/**
 * The checkpoint a turn starts with, or null: what a turn waits on before
 * its provider runs, stated here. It waits for the `before` snapshot only,
 * at most `waitMs` and never past `signal` (Stop); the snapshot's ref is
 * written after, still under the project lock, so nothing else reads the
 * checkpoint before it exists. A capture already running when the turn
 * stops waiting runs on, so the next one finds the shadow index current,
 * and pins nothing; one still queued behind another does not start. Git is
 * not killed: a killed `add` leaves the shadow index locked on Windows.
 * @param {{ chatId: string, projectPath: string, signal?: AbortSignal, waitMs?: number }} options
 * @returns {Promise<string | null>}
 */
export const captureTurnCheckpoint = ({
  chatId,
  projectPath,
  signal,
  waitMs = TURN_CHECKPOINT_WAIT_MS,
}) =>
  new Promise((resolve) => {
    let waiting = true;
    const stopWaiting = (checkpointId, problem) => {
      if (!waiting) return;
      waiting = false;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (problem)
        console.warn(
          "[checkpoints] Skipping checkpoint for this turn:",
          problem,
        );
      resolve(checkpointId);
    };
    const onAbort = () => stopWaiting(null);
    const timer = setTimeout(
      () =>
        stopWaiting(
          null,
          new Error(`Checkpoint capture took longer than ${waitMs} ms.`),
        ),
      waitMs,
    );
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });

    withProjectCheckpointLock(projectPath, async () => {
      if (!waiting) return;
      const checkpointId = randomUUID();
      const beforeTree = await snapshotWorkingTreeUnlocked(projectPath);
      if (!waiting) return;
      stopWaiting(checkpointId);
      await writeRef(
        projectPath,
        `${getCheckpointRefPrefix(chatId, checkpointId)}/before`,
        beforeTree,
      );
    }).catch((error) => {
      if (waiting) stopWaiting(null, error);
      else console.warn("[checkpoints] Failed to record a checkpoint:", error);
    });
  });

const finalizeCheckpointUnlocked = async ({
  chatId,
  checkpointId,
  projectPath,
}) => {
  const afterTree = await snapshotWorkingTreeUnlocked(projectPath);
  await writeRef(
    projectPath,
    `${getCheckpointRefPrefix(chatId, checkpointId)}/after`,
    afterTree,
  );
  finalizeCount += 1;
  if (finalizeCount % GC_AUTO_INTERVAL === 0) {
    await runShadowGit(
      projectPath,
      ["-c", "gc.auto=6700", "gc", "--auto", "--quiet"],
      { allowFailure: true },
    );
  }
  return afterTree;
};

export const finalizeCheckpoint = ({ chatId, checkpointId, projectPath }) =>
  withProjectCheckpointLock(projectPath, () =>
    finalizeCheckpointUnlocked({ chatId, checkpointId, projectPath }),
  );

const loadCheckpointTrees = async ({ chatId, checkpointId, projectPath }) => {
  await ensureShadowRepository(projectPath);
  const prefix = getCheckpointRefPrefix(chatId, checkpointId);
  const beforeTree = await readRef(projectPath, `${prefix}/before`);
  if (!beforeTree) {
    throw new CheckpointNotFoundError();
  }

  let afterTree = await readRef(projectPath, `${prefix}/after`);
  let complete = true;
  if (!afterTree) {
    afterTree = await finalizeCheckpointUnlocked({
      chatId,
      checkpointId,
      projectPath,
    });
    complete = false;
  }

  return { afterTree, beforeTree, complete };
};

const mapChangeStatus = (code) => {
  switch (code[0]) {
    case "A":
    case "C":
      return "added";
    case "D":
      return "deleted";
    case "R":
      return "renamed";
    default:
      return "modified";
  }
};

const parseNameStatus = (output) => {
  const tokens = output.split("\0");
  const entries = [];
  let index = 0;
  while (index < tokens.length) {
    const code = tokens[index];
    if (!code) {
      index += 1;
      continue;
    }
    if (code.startsWith("R") || code.startsWith("C")) {
      const previousPath = tokens[index + 1] ?? "";
      const filePath = tokens[index + 2] ?? "";
      if (filePath) {
        entries.push({
          filePath,
          previousPath: previousPath || null,
          status: mapChangeStatus(code),
        });
      }
      index += 3;
      continue;
    }
    const filePath = tokens[index + 1] ?? "";
    if (filePath) {
      entries.push({
        filePath,
        previousPath: null,
        status: mapChangeStatus(code),
      });
    }
    index += 2;
  }
  return entries;
};

const parseNumstat = (output) => {
  const tokens = output.split("\0");
  const stats = new Map();
  let index = 0;
  while (index < tokens.length) {
    const token = tokens[index];
    if (!token) {
      index += 1;
      continue;
    }
    const [added, deleted, inlinePath] = token.split("\t");
    let filePath = inlinePath ?? "";
    if (!filePath) {
      filePath = tokens[index + 2] ?? "";
      index += 3;
    } else {
      index += 1;
    }
    if (!filePath) {
      continue;
    }
    const binary = added === "-" || deleted === "-";
    stats.set(filePath, {
      additions: binary ? 0 : Number.parseInt(added, 10) || 0,
      binary,
      deletions: binary ? 0 : Number.parseInt(deleted, 10) || 0,
    });
  }
  return stats;
};

const listTreeChanges = async (
  projectPath,
  fromTree,
  toTree,
  pathspecs = [],
) => {
  const pathArgs = pathspecs.length > 0 ? ["--", ...pathspecs] : [];
  const [nameStatus, numstat] = await Promise.all([
    runShadowGit(projectPath, [
      "diff-tree",
      "-r",
      "-M",
      "--name-status",
      "-z",
      fromTree,
      toTree,
      ...pathArgs,
    ]),
    runShadowGit(projectPath, [
      "diff-tree",
      "-r",
      "-M",
      "--numstat",
      "-z",
      fromTree,
      toTree,
      ...pathArgs,
    ]),
  ]);
  const stats = parseNumstat(numstat.stdout);
  return parseNameStatus(nameStatus.stdout).map((entry) => ({
    ...entry,
    ...(stats.get(entry.filePath) ?? {
      additions: 0,
      binary: false,
      deletions: 0,
    }),
  }));
};

export const listCheckpointChanges = ({ chatId, checkpointId, projectPath }) =>
  withProjectCheckpointLock(projectPath, async () => {
    const { afterTree, beforeTree, complete } = await loadCheckpointTrees({
      chatId,
      checkpointId,
      projectPath,
    });
    const changes = await listTreeChanges(projectPath, beforeTree, afterTree);
    if (changes.length === 0) {
      return { complete, files: [] };
    }

    const currentTree = await snapshotWorkingTreeUnlocked(projectPath);
    const modifiedSincePaths = new Set();
    if (currentTree !== afterTree) {
      const result = await runShadowGit(projectPath, [
        "diff-tree",
        "-r",
        "--name-only",
        "-z",
        afterTree,
        currentTree,
      ]);
      for (const entry of result.stdout.split("\0")) {
        if (entry) {
          modifiedSincePaths.add(entry);
        }
      }
    }

    return {
      complete,
      files: changes.map((change) => ({
        ...change,
        modifiedSince:
          modifiedSincePaths.has(change.filePath) ||
          (change.previousPath !== null &&
            modifiedSincePaths.has(change.previousPath)),
      })),
    };
  });

const normalizeRequestPath = (projectPath, filePath) => {
  const normalized = normalizePath(filePath).replace(/^\.\//, "");
  resolveProjectPath(projectPath, normalized);
  if (!normalized || normalized === "." || path.isAbsolute(normalized)) {
    throw new Error("Path is outside of the project root.");
  }
  return normalized;
};

const getFilePatch = async (
  projectPath,
  beforeTree,
  afterTree,
  filePath,
  previousPath,
) => {
  const pathspecs = previousPath ? [filePath, previousPath] : [filePath];
  const result = await runShadowGit(projectPath, [
    "diff-tree",
    "-r",
    "-p",
    "-M",
    "--no-color",
    "--no-ext-diff",
    "--binary",
    beforeTree,
    afterTree,
    "--",
    ...pathspecs,
  ]);
  return result.stdout;
};

export const getCheckpointFileDiff = ({
  chatId,
  checkpointId,
  filePath,
  previousPath = null,
  projectPath,
}) =>
  withProjectCheckpointLock(projectPath, async () => {
    const normalizedFilePath = normalizeRequestPath(projectPath, filePath);
    const normalizedPreviousPath = previousPath
      ? normalizeRequestPath(projectPath, previousPath)
      : null;
    const { afterTree, beforeTree } = await loadCheckpointTrees({
      chatId,
      checkpointId,
      projectPath,
    });
    const [change] = await listTreeChanges(
      projectPath,
      beforeTree,
      afterTree,
      normalizedPreviousPath
        ? [normalizedFilePath, normalizedPreviousPath]
        : [normalizedFilePath],
    );
    const diff = await getFilePatch(
      projectPath,
      beforeTree,
      afterTree,
      normalizedFilePath,
      normalizedPreviousPath,
    );

    return {
      binary: change?.binary ?? false,
      diff,
      filePath: normalizedFilePath,
      parsedDiff: await parseSingleFileDiff(diff),
      previousPath: change?.previousPath ?? normalizedPreviousPath,
      status: change?.status ?? "modified",
    };
  });

const removeProjectFile = async (projectPath, filePath) => {
  const absolutePath = resolveProjectPath(projectPath, filePath);
  await fs.rm(absolutePath, { force: true, recursive: false });
};

const readTreeEntry = async (projectPath, tree, filePath) => {
  const result = await runShadowGit(
    projectPath,
    ["ls-tree", "-z", tree, "--", filePath],
    { allowFailure: true },
  );
  if (!result.ok) {
    return null;
  }
  const [entry] = result.stdout.split("\0");
  if (!entry) {
    return null;
  }
  const match = /^(\d{6}) (\w+) ([0-9a-f]+)\t(.*)$/.exec(entry);
  if (!match) {
    return null;
  }
  return { mode: match[1], object: match[3], type: match[2] };
};

const writeFileFromTree = async (projectPath, tree, filePath) => {
  const entry = await readTreeEntry(projectPath, tree, filePath);
  if (!entry) {
    await removeProjectFile(projectPath, filePath);
    return;
  }
  if (entry.type !== "blob") {
    throw new Error("Only regular files can be restored.");
  }
  if (entry.mode === "120000") {
    throw new Error("Symbolic links cannot be restored.");
  }

  const contents = await runShadowGit(
    projectPath,
    ["cat-file", "blob", entry.object],
    { encoding: "buffer" },
  );
  const absolutePath = resolveProjectPath(projectPath, filePath);
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, contents.stdout);
};

const restoreFileByOverwrite = async ({
  beforeTree,
  filePath,
  previousPath,
  projectPath,
}) => {
  if (previousPath && previousPath !== filePath) {
    await writeFileFromTree(projectPath, beforeTree, previousPath);
    await removeProjectFile(projectPath, filePath);
    return;
  }
  await writeFileFromTree(projectPath, beforeTree, filePath);
};

const restoreFileByMerge = async ({
  afterTree,
  beforeTree,
  filePath,
  previousPath,
  projectPath,
}) => {
  const patch = await getFilePatch(
    projectPath,
    beforeTree,
    afterTree,
    filePath,
    previousPath,
  );
  if (!patch.trim()) {
    return { message: null, ok: true };
  }

  const applyArgs = ["apply", "-R", "--whitespace=nowarn"];
  const check = await runShadowGitWithInput(
    projectPath,
    [...applyArgs, "--check"],
    patch,
  );
  if (!check.ok) {
    return { message: check.stderr.trim() || null, ok: false };
  }

  const apply = await runShadowGitWithInput(projectPath, applyArgs, patch);
  if (!apply.ok) {
    return { message: apply.stderr.trim() || null, ok: false };
  }
  return { message: null, ok: true };
};

export const restoreCheckpointFiles = ({
  chatId,
  checkpointId,
  filePaths,
  mode = "merge",
  projectPath,
}) =>
  withProjectCheckpointLock(projectPath, async () => {
    const { afterTree, beforeTree } = await loadCheckpointTrees({
      chatId,
      checkpointId,
      projectPath,
    });
    const changes = await listTreeChanges(projectPath, beforeTree, afterTree);
    const changesByPath = new Map(
      changes.map((change) => [change.filePath, change]),
    );

    const results = [];
    for (const requestedPath of filePaths) {
      let filePath;
      try {
        filePath = normalizeRequestPath(projectPath, requestedPath);
      } catch (error) {
        results.push({
          filePath: requestedPath,
          message: error instanceof Error ? error.message : String(error),
          status: "error",
        });
        continue;
      }

      const change = changesByPath.get(filePath);
      if (!change) {
        results.push({
          filePath,
          message: "This file was not changed in the turn.",
          status: "error",
        });
        continue;
      }

      try {
        if (mode === "overwrite") {
          await restoreFileByOverwrite({
            beforeTree,
            filePath,
            previousPath: change.previousPath,
            projectPath,
          });
          results.push({ filePath, message: null, status: "restored" });
          continue;
        }

        const merged = await restoreFileByMerge({
          afterTree,
          beforeTree,
          filePath,
          previousPath: change.previousPath,
          projectPath,
        });
        results.push({
          filePath,
          message: merged.message,
          status: merged.ok ? "restored" : "conflict",
        });
      } catch (error) {
        results.push({
          filePath,
          message: error instanceof Error ? error.message : String(error),
          status: "error",
        });
      }
    }

    return { results };
  });

export const deleteChatCheckpoints = ({ chatId, projectPath }) =>
  withProjectCheckpointLock(projectPath, async () => {
    await ensureShadowRepository(projectPath);
    const prefix = `${REF_NAMESPACE}/${sanitizeRefSegment(chatId)}/`;
    const result = await runShadowGit(
      projectPath,
      ["for-each-ref", "--format=%(refname)", prefix],
      { allowFailure: true },
    );
    if (!result.ok) {
      return 0;
    }
    const refs = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (refs.length > 0) {
      const batch = refs.map((ref) => `delete ${ref}\n`).join("");
      const deleted = await runShadowGitWithInput(
        projectPath,
        ["update-ref", "--stdin"],
        batch,
      );
      if (!deleted.ok) {
        for (const ref of refs) {
          await runShadowGit(projectPath, ["update-ref", "-d", ref], {
            allowFailure: true,
          });
        }
      }
    }
    return refs.length;
  });

export const deleteProjectCheckpoints = (projectPath) =>
  withProjectCheckpointLock(projectPath, async () => {
    const shadowDir = getShadowRepoDirectory(projectPath);
    ensuredShadowRepositories.delete(shadowDir);
    await fs.rm(shadowDir, { force: true, recursive: true });
  });
