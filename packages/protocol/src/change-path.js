// @ts-check
// Tool and Git paths may arrive from different platforms. These keys match
// provider output to a preview. Never use them to authorize file access.

/** @param {string} value */
export const normalizePathForCompare = (value) =>
  value.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();

/**
 * Preserve the tool's spelling while stripping only a full project prefix.
 * @param {string | null | undefined} filePath
 * @param {string | null | undefined} projectPath
 */
export const getProjectRelativeFilePath = (filePath, projectPath) => {
  if (!filePath) {
    return null;
  }

  const normalizedFilePath = filePath.replace(/\\/g, "/");
  if (!projectPath) {
    return normalizedFilePath;
  }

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
