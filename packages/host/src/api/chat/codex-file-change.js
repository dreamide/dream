import {
  getProjectGitDiff,
  gitRepositories,
  listProjectGitChanges,
} from "../project-git/core.js";
import { getFirstString, getString, isRecord } from "./codex-values.js";

const normalizePathForCompare = (value) =>
  value.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();

const getProjectRelativeFilePath = (projectPath, filePath) => {
  if (!filePath) {
    return null;
  }

  const normalizedFilePath = filePath.replace(/\\/g, "/");
  const normalizedProjectPath = projectPath
    .replace(/\\/g, "/")
    .replace(/\/+$/g, "");
  const filePathKey = normalizePathForCompare(normalizedFilePath);
  const projectPathKey = normalizePathForCompare(normalizedProjectPath);
  const projectPrefix = `${projectPathKey}/`;

  if (filePathKey.startsWith(projectPrefix)) {
    return normalizedFilePath.slice(normalizedProjectPath.length + 1);
  }

  return normalizedFilePath;
};

const getFileChangePath = (change) =>
  getFirstString(
    change?.path,
    change?.filePath,
    change?.file_path,
    change?.filename,
    change?.name,
    change?.file?.path,
    change?.file?.filePath,
    change?.file?.filename,
    change?.file?.name,
  );

const inferProjectGitStatus = (change) => {
  const normalizedStatus = String(
    change?.status ?? change?.kind ?? change?.type ?? "",
  ).toLowerCase();

  if (
    normalizedStatus.includes("add") ||
    normalizedStatus.includes("create") ||
    normalizedStatus.includes("new") ||
    normalizedStatus.includes("untracked")
  ) {
    return "untracked";
  }
  if (
    normalizedStatus.includes("delete") ||
    normalizedStatus.includes("remove")
  ) {
    return "deleted";
  }
  if (normalizedStatus.includes("rename")) {
    return "renamed";
  }
  if (normalizedStatus.includes("copy")) {
    return "copied";
  }

  return "modified";
};

const getMatchingGitChange = (gitChanges, projectPath, filePath) => {
  const projectRelativePath = getProjectRelativeFilePath(projectPath, filePath);
  if (!projectRelativePath) {
    return null;
  }

  const targetKey = normalizePathForCompare(projectRelativePath);
  return (
    gitChanges.find(
      (change) => normalizePathForCompare(change.path) === targetKey,
    ) ?? null
  );
};

const loadFileChangeDiff = async ({ change, gitChanges, projectPath }) => {
  const filePath = getFileChangePath(change);
  if (!filePath) {
    return null;
  }

  const matchingChange = getMatchingGitChange(
    gitChanges,
    projectPath,
    filePath,
  );
  const projectRelativePath = getProjectRelativeFilePath(projectPath, filePath);
  const diffPath = matchingChange?.path ?? projectRelativePath ?? filePath;
  const payload = await getProjectGitDiff(projectPath, diffPath, {
    previousPath: matchingChange?.previousPath ?? null,
    status: matchingChange?.status ?? inferProjectGitStatus(change),
  });

  if (!payload.diff.trim()) {
    return null;
  }

  return {
    diff: payload.diff,
    filePath: payload.filePath,
    previousPath: payload.previousPath,
    status: payload.status,
  };
};

export const buildFileChangeOutput = async ({ item, projectPath }) => {
  const changes = Array.isArray(item.changes) ? item.changes : [];
  const output = {
    changes,
    diff: getString(item.diff) ?? getString(item.patch),
    filePath:
      getFirstString(item.filePath, item.path, item.file_path, item.file) ??
      getFileChangePath(changes[0]) ??
      null,
    status: item.status ?? "completed",
  };

  if (output.diff?.trim()) {
    return output;
  }

  try {
    // Codex just changed files outside git: read past anything remembered.
    gitRepositories.forget();
    const gitStatus = await listProjectGitChanges(projectPath);
    const enrichedChanges = new Array(changes.length);
    const DIFF_CONCURRENCY = 6;
    for (let offset = 0; offset < changes.length; offset += DIFF_CONCURRENCY) {
      const slice = changes.slice(offset, offset + DIFF_CONCURRENCY);
      const batch = await Promise.all(
        slice.map(async (change) => {
          if (!isRecord(change)) {
            return change;
          }

          const diff = await loadFileChangeDiff({
            change,
            gitChanges: gitStatus.changes,
            projectPath,
          }).catch(() => null);

          return diff
            ? {
                ...change,
                diff: diff.diff,
                previousPath: diff.previousPath,
                status: diff.status,
              }
            : change;
        }),
      );
      for (let i = 0; i < batch.length; i += 1) {
        enrichedChanges[offset + i] = batch[i];
      }
    }
    const diffs = enrichedChanges
      .map((change) => (isRecord(change) ? getString(change.diff) : null))
      .filter((diff) => diff?.trim());

    return {
      ...output,
      changes: enrichedChanges,
      diff: diffs.length > 0 ? diffs.join("\n\n") : output.diff,
    };
  } catch {
    return output;
  }
};
