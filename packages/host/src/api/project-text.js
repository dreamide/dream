import { promises as fs, constants as fsConstants } from "node:fs";
import path from "node:path";
import {
  decodeTextBuffer,
  ensureProjectDirectory,
  resolveProjectPath,
} from "./project-git/files.js";
import { RouteError } from "./shared/json-route.js";

const FILE_WRITE_MAX_BYTES = 5 * 1024 * 1024;
/**
 * The path of `relative` inside `root`, which need not exist yet; refused
 * when it, or the nearest part of it that exists, leads outside `root`'s
 * real location. A link is followed, and one that leads nowhere is refused:
 * writing through it would make its target, wherever that is.
 */
const resolveWritablePath = async (root, relative) => {
  const realRoot = await fs.realpath(root);
  const target = resolveProjectPath(realRoot, relative);
  let existing = target;
  // The nearest part that exists, a link included, without following it.
  while (!(await fs.lstat(existing).catch(missingOnly))) {
    const parent = path.dirname(existing);
    if (parent === existing)
      throw new RouteError(`${relative} is not in the Project.`, 400);
    existing = parent;
  }
  const real = await fs.realpath(existing).catch(() => null);
  if (!real) {
    throw new RouteError(`${relative} leads outside the Project.`, 400);
  }
  resolveProjectPath(realRoot, real);
  return path.resolve(real, path.relative(existing, target));
};

const PROJECT_FILE_PREVIEW_MAX_BYTES = 1024 * 1024;

export const detectProjectFileLineEnding = (content) =>
  content.includes("\r\n") ? "crlf" : "lf";

export const serializeProjectFileContent = (content, lineEnding) =>
  lineEnding === "crlf" ? content.replace(/\r?\n/g, "\r\n") : content;

const formatBytes = (bytes) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.ceil(bytes / 1024)} KB`;
  return `${Math.ceil(bytes / (1024 * 1024))} MB`;
};

export const resolveRealProjectFilePath = async (projectPath, filePath) => {
  const projectRoot = await fs.realpath(projectPath);
  const absolutePath = resolveProjectPath(projectPath, filePath);
  const realAbsolutePath = await fs.realpath(absolutePath);
  resolveProjectPath(projectRoot, realAbsolutePath);
  return realAbsolutePath;
};

const getProjectFileWritability = async (absolutePath) => {
  try {
    await fs.access(absolutePath, fsConstants.W_OK);
    return { readOnlyReason: null, writable: true };
  } catch {
    return {
      readOnlyReason:
        "This file is read-only because Dream does not have permission to write it.",
      writable: false,
    };
  }
};

/**
 * A text file in a Project, whole or by lines, with its line ending and
 * whether Dream may write it; refused when it is large, binary or outside
 * the Project.
 */
export const readProjectTextFile = async ({
  endLine,
  filePath,
  projectPath,
  startLine,
}) => {
  const absolutePath = await resolveRealProjectFilePath(projectPath, filePath);
  const stats = await fs.stat(absolutePath);
  if (!stats.isFile()) {
    throw new RouteError(`Not a file: ${filePath}`, 400);
  }

  if (stats.size > PROJECT_FILE_PREVIEW_MAX_BYTES) {
    throw new RouteError(
      `Files larger than ${formatBytes(PROJECT_FILE_PREVIEW_MAX_BYTES)} are not previewed.`,
      413,
    );
  }

  const fullData = await fs.readFile(absolutePath);
  const fullText = decodeTextBuffer(fullData);
  if (fullText === null) {
    throw new RouteError("Binary files cannot be previewed.", 415);
  }
  const lineEnding = detectProjectFileLineEnding(fullText);
  const writability = await getProjectFileWritability(absolutePath);

  if (!startLine && !endLine) {
    return { content: fullText, filePath, lineEnding, ...writability };
  }

  const lines = fullText.split(/\r?\n/);
  const safeStart = Math.max(1, startLine ?? 1);
  const safeEnd = Math.min(lines.length, endLine ?? lines.length);
  if (safeStart > safeEnd) {
    throw new RouteError("startLine cannot be greater than endLine.", 400);
  }

  return {
    content: lines.slice(safeStart - 1, safeEnd).join("\n"),
    endLine: safeEnd,
    filePath,
    lineEnding,
    startLine: safeStart,
    ...writability,
  };
};

const missingOnly = (error) => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
  throw error;
};

// Both entry points share a lane per canonical path, even for blind
// replacements. External tools can still change the file independently.
const fileWrites = new Map();

async function writeText(
  { projectPath, filePath, content, expectedContent },
  editor,
) {
  const limit = editor ? PROJECT_FILE_PREVIEW_MAX_BYTES : FILE_WRITE_MAX_BYTES;
  const checkSize = (text) => {
    if (Buffer.byteLength(text, "utf8") > limit)
      throw new RouteError(
        `Files larger than ${formatBytes(limit)} cannot be edited here.`,
        413,
      );
  };
  checkSize(content);
  await ensureProjectDirectory(projectPath);
  const target = editor
    ? await resolveRealProjectFilePath(projectPath, filePath)
    : await resolveWritablePath(projectPath, filePath);
  const previous = fileWrites.get(target);
  const write = (async () => {
    await previous?.catch(() => {});
    const stats = await fs.stat(target).catch(missingOnly);
    if (stats && !stats.isFile())
      throw new RouteError(`Not a file: ${filePath}`, 400);
    if (stats) {
      const writable = await getProjectFileWritability(target);
      if (!writable.writable)
        throw new RouteError(writable.readOnlyReason, 403);
    }
    let bytes = content;
    let serializedContent = content;
    let lineEnding;
    if (expectedContent !== undefined) {
      const conflict = () =>
        new RouteError(
          "The file changed on disk after editing began. Reopen it before saving.",
          409,
        );
      if (!stats || stats.size > limit) throw conflict();
      const currentData = await fs.readFile(target).catch((error) => {
        if (error.code === "EACCES" || error.code === "EPERM")
          throw new RouteError(
            "Cannot read the file to verify its contents.",
            403,
          );
        throw error;
      });
      const current = decodeTextBuffer(currentData);
      if (current === null)
        throw new RouteError("Binary files cannot be edited.", 415);
      if (current !== expectedContent) throw conflict();
      lineEnding = detectProjectFileLineEnding(current);
      if (editor)
        serializedContent = serializeProjectFileContent(content, lineEnding);
      // Full reads omit the UTF-8 signature. Keep it outside the text contract.
      bytes = currentData.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))
        ? `\uFEFF${serializedContent}`
        : serializedContent;
      checkSize(bytes);
    }
    if (!stats) {
      await fs
        .mkdir(path.dirname(target), { recursive: true })
        .catch((error) => {
          if (error.code === "ENOTDIR" || error.code === "EEXIST")
            throw new RouteError("Parent path is not a directory.", 400);
          throw error;
        });
    }
    await fs.writeFile(target, bytes, "utf8");
    return editor
      ? { content: serializedContent, filePath, lineEnding }
      : {
          bytes: Buffer.byteLength(bytes, "utf8"),
          created: !stats,
          path: filePath,
        };
  })();
  fileWrites.set(target, write);
  try {
    return await write;
  } finally {
    if (fileWrites.get(target) === write) fileWrites.delete(target);
  }
}

export const writeProjectFile = (request) => writeText(request, true);
export const writeHubFile = (request) => writeText(request, false);
