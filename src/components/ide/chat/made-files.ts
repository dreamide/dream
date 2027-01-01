import type { CheckpointChangesResponse } from "@dream/protocol/types/checkpoints.js";
import type { UIMessage } from "ai";
import {
  describeImage,
  describeWrite,
  getToolCallSource,
  getToolKind,
  isToolLikePart,
  type ToolKind,
  type ToolLikePart,
} from "../assistant-message-tools";
import { resolveProjectFilePath } from "../project-file-path";

/** Tools that can leave a file behind without saying which. */
const UNREPORTED_WRITERS: ReadonlySet<ToolKind | null> = new Set([
  "agent",
  "command",
  "mcp",
  "orchestration",
  // A tool Dream does not know.
  null,
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Codex names a change's kind as text or as `{ type }`. */
const isDeletion = (kind: unknown) =>
  /^(?:delete|deleted|remove|removed)$/i.test(
    String(isRecord(kind) ? kind.type : kind),
  );

/** Every file one write names: a single call can change several. */
const pathsWritten = (part: ToolLikePart): string[] => {
  const changes = [part.input, part.output].flatMap((value) =>
    isRecord(value) && Array.isArray(value.changes) ? value.changes : [],
  );
  if (changes.length > 0) {
    return changes.flatMap((change) =>
      isRecord(change) &&
      typeof change.path === "string" &&
      !isDeletion(change.kind ?? change.status ?? change.type)
        ? [change.path]
        : [],
    );
  }
  const { changeStatus, path } = describeWrite(getToolCallSource(part));
  return path && !isDeletion(changeStatus) ? [path] : [];
};

/** An agent's own bookkeeping, not something it made for the user. */
const isHidden = (file: string) =>
  file
    .split("/")
    .some((segment) => segment.startsWith(".") || segment === "node_modules");

/** Whether a reply ran anything whose files only its checkpoint can name. */
export const mayHaveUnreportedFiles = (message: UIMessage) =>
  message.parts.some(
    (part) => isToolLikePart(part) && UNREPORTED_WRITERS.has(getToolKind(part)),
  );

/**
 * The files a reply made or changed, by their paths in the Project: those its
 * writes name, then those its checkpoint found (`changes`, null when there is
 * none), which a command or another agent made. An image the reply already
 * shows is left out.
 */
export const madeFiles = (
  message: UIMessage,
  projectPath: string,
  changes: CheckpointChangesResponse["files"] | null,
): string[] => {
  const files = new Set<string>();
  const shown = new Set<string>();
  const inProject = (path: string | null) =>
    path ? resolveProjectFilePath(projectPath, path) : null;

  for (const part of message.parts) {
    if (!isToolLikePart(part) || part.state !== "output-available") continue;
    const kind = getToolKind(part);
    if (kind === "image") {
      const { file, path } = describeImage(getToolCallSource(part));
      const image = inProject(file ?? path);
      if (image) shown.add(image);
    } else if (kind === "write") {
      for (const path of pathsWritten(part)) {
        const file = inProject(path);
        if (file) files.add(file);
      }
    }
  }
  // Written and gone again by the end of the reply, or moved.
  for (const change of changes ?? []) {
    if (change.status === "deleted") files.delete(change.filePath);
    else files.add(change.filePath);
    if (change.previousPath) files.delete(change.previousPath);
  }
  return [...files].filter((file) => !shown.has(file) && !isHidden(file));
};
