// What each image of a collection was made from, kept in a file in its
// folder: it goes where the folder goes, and outlives the chats that made the
// images. Images made from one another share a `stack`. An image missing here
// (added by hand, or older than the history) is one of its own.
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";

const HISTORY_FILE = ".dream-history.json";

/**
 * @typedef {import("@dream/protocol/types/project-files.js").CollectionHistoryImage} HistoryImage
 */

/** @param {any} image @returns {image is HistoryImage} */
const isHistoryImage = (image) =>
  typeof image?.file === "string" &&
  typeof image.stack === "string" &&
  (image.parent === null || typeof image.parent === "string") &&
  (image.prompt === null || typeof image.prompt === "string");

/**
 * The images of `folder` whose making is known, oldest first.
 * @param {string} folder
 * @returns {Promise<HistoryImage[]>}
 */
export const readImageHistory = async (folder) => {
  try {
    const { images } = JSON.parse(
      await fs.readFile(path.join(folder, HISTORY_FILE), "utf8"),
    );
    return Array.isArray(images) ? images.filter(isHistoryImage) : [];
  } catch (error) {
    // A history nobody can read is started over.
    if (error?.code === "ENOENT" || error instanceof SyntaxError) return [];
    throw error;
  }
};

/** The last change to each folder's history: they are made one at a time. */
const changes = new Map();

/**
 * @param {string} folder
 * @param {(images: HistoryImage[]) => HistoryImage[]} change
 */
const changeHistory = (folder, change) => {
  const file = path.join(folder, HISTORY_FILE);
  const run = async () => {
    const images = change(await readImageHistory(folder));
    const draft = `${file}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(draft, `${JSON.stringify({ images }, null, 2)}\n`);
      await fs.rename(draft, file);
    } catch (error) {
      await fs.rm(draft, { force: true }).catch(() => {});
      throw error;
    }
  };
  const next = (changes.get(folder) ?? Promise.resolve()).then(run, run);
  changes.set(folder, next);
  const settle = () => {
    if (changes.get(folder) === next) changes.delete(folder);
  };
  next.then(settle, settle);
  return next;
};

/** Without `file`. What was made from it stays in its stack. */
const without = (images, file) =>
  images
    .filter((image) => image.file !== file)
    .map((image) =>
      image.parent === file ? { ...image, parent: null } : image,
    );

/**
 * Remembers a new image, and the one it was made from.
 * @param {string} folder
 * @param {{ file: string, parent?: string | null, prompt?: string | null }} made
 */
export const rememberImage = (folder, { file, parent = null, prompt = null }) =>
  changeHistory(folder, (known) => {
    // A name can be used again once its image is gone.
    const images = without(known, file);
    if (!parent)
      return [...images, { file, parent, prompt, stack: randomUUID() }];
    let source = images.find((image) => image.file === parent);
    if (!source) {
      source = {
        file: parent,
        parent: null,
        prompt: null,
        stack: randomUUID(),
      };
      images.push(source);
    }
    return [...images, { file, parent, prompt, stack: source.stack }];
  });

/**
 * @param {string} folder
 * @param {string} file
 */
export const forgetImage = (folder, file) =>
  changeHistory(folder, (images) => without(images, file));
