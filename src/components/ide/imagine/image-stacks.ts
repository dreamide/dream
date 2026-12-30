import type { CollectionHistoryImage } from "@dream/protocol/types/project-files.js";

export interface ImageVersion {
  file: string;
  /** The version it was made from, counted from 1; null when unknown. */
  madeFrom: number | null;
  prompt: string | null;
}

/** An image and those made from it by editing. */
export interface ImageStack {
  /** Oldest first. */
  versions: ImageVersion[];
  /** The version made last. */
  latest: string;
}

/**
 * The images in `files` (newest first), each with its versions, in the order
 * of their newest file. One the history does not know is its own stack.
 */
export const stackImages = (
  files: readonly string[],
  history: readonly CollectionHistoryImage[],
): ImageStack[] => {
  const present = new Set(files);
  const madeBy = new Map<string, CollectionHistoryImage[]>();
  const stackOf = new Map<string, string>();
  for (const image of history) {
    if (!present.has(image.file)) continue;
    stackOf.set(image.file, image.stack);
    const made = madeBy.get(image.stack);
    if (made) made.push(image);
    else madeBy.set(image.stack, [image]);
  }

  const stacks: ImageStack[] = [];
  const shown = new Set<string>();
  for (const file of files) {
    const id = stackOf.get(file);
    if (id === undefined) {
      stacks.push({
        latest: file,
        versions: [{ file, madeFrom: null, prompt: null }],
      });
      continue;
    }
    if (shown.has(id)) continue;
    shown.add(id);
    const made = madeBy.get(id) ?? [];
    const numbers = new Map(
      made.map((image, index) => [image.file, index + 1]),
    );
    const versions = made.map(({ file: version, parent, prompt }) => ({
      file: version,
      madeFrom: parent === null ? null : (numbers.get(parent) ?? null),
      prompt,
    }));
    stacks.push({ latest: made[made.length - 1].file, versions });
  }
  return stacks;
};
