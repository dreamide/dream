// Saves the images an Agent turn creates into its Project's folder, for a
// Project of kind `dream.image`. An agent leaves an image in its own session
// folder, where the Project's files do not show it; the collector copies it.
// An agent that reports no image but writes one into the folder is covered
// too: what is new when the turn ends is reported as created.
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { isImageFile } from "@dream/protocol/image-files.js";
import { rememberImage } from "./image-history.js";

/** No agent makes an image near this size; a larger file is something else. */
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const MAX_NAME_ATTEMPTS = 1000;
const NAME_WORDS = 6;
const NAME_LENGTH = 48;

/** A file name from what was asked for, in any script: `red-circle-on-white`. */
const nameOf = (text) =>
  [
    ...String(text ?? "")
      .normalize("NFKC")
      .toLowerCase()
      .split(/[^\p{L}\p{M}\p{N}]+/u)
      .filter(Boolean)
      .slice(0, NAME_WORDS)
      .join("-"),
  ]
    .slice(0, NAME_LENGTH)
    .join("")
    .replace(/-+$/, "");

/**
 * What the turns running in each folder have reported. A collection's chats
 * share it, so an image one turn saves is not new to another.
 * @type {Map<string, Set<Set<string>>>}
 */
const runningIn = new Map();

const isWithin = (folder, file) => {
  const relative = path.relative(folder, file);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
};

/** The images directly in `folder`, by name, each with what it holds now. */
const imagesIn = async (folder) => {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const images = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && isImageFile(entry.name))
      .map(async ({ name }) => {
        const stats = await fs.stat(path.join(folder, name)).catch(() => null);
        return stats ? [[name, `${stats.size}:${stats.mtimeMs}`]] : [];
      }),
  );
  return new Map(images.flat());
};

/**
 * Files are named after `asked`, the user's own words: the prompt an agent
 * writes from them opens with instructions. It is used when they said none.
 * The turn of an `edit` names them after the image it changes instead. Each
 * new image is put in the collection's history before it is reported.
 * @param {string} projectPath
 * @param {{
 *   asked?: string | null,
 *   edit?: import("@dream/protocol/image-edits.js").ImageEdit | null,
 * }} [options]
 * @returns {Promise<{
 *   save: (sourcePath: string, prompt?: string | null) => Promise<string>,
 *   findNew: () => Promise<string[]>,
 * }>}
 */
export const createImageCollector = async (
  projectPath,
  { asked, edit = null } = {},
) => {
  const before = await imagesIn(projectPath);
  const reported = new Set();
  const running = runningIn.get(projectPath) ?? new Set();
  runningIn.set(projectPath, running.add(reported));
  const report = (file) => {
    for (const files of running) files.add(file);
  };
  const remember = async (file, prompt) => {
    // One changed in place is what it was, not a new version of itself.
    if (before.has(file) || file === edit?.file) return;
    try {
      await rememberImage(projectPath, {
        file,
        parent: edit?.file ?? null,
        prompt: edit?.prompt || asked || prompt || null,
      });
    } catch (error) {
      console.warn("[images] Updating the image history failed.", error);
    }
  };

  return {
    /**
     * Copies `sourcePath` into the folder under a name of its own and answers
     * that name. An image already in the folder stays where it is.
     */
    async save(sourcePath, prompt) {
      const source = path.resolve(projectPath, sourcePath);
      if (!isImageFile(source)) throw new Error("The agent saved no image.");
      if (isWithin(projectPath, source)) {
        const file = path.relative(projectPath, source).replaceAll("\\", "/");
        report(file);
        await remember(file, prompt);
        return file;
      }
      const stats = await fs.stat(source);
      if (!stats.isFile() || stats.size > MAX_IMAGE_BYTES)
        throw new Error("The created image could not be saved.");

      const base =
        (edit && path.parse(edit.file).name.replace(/-\d+$/, "")) ||
        nameOf(asked) ||
        nameOf(prompt) ||
        "image";
      const extension = path.extname(source).toLowerCase();
      for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
        const file = `${base}${attempt === 1 ? "" : `-${attempt}`}${extension}`;
        try {
          // Fails when the name is taken, so two images never share one.
          await fs.copyFile(
            source,
            path.join(projectPath, file),
            constants.COPYFILE_EXCL,
          );
          report(file);
          await remember(file, prompt);
          return file;
        } catch (error) {
          if (error?.code !== "EEXIST") throw error;
        }
      }
      throw new Error("The created image could not be saved.");
    },

    /**
     * Images that appeared or changed since the turn began, unreported. Asked
     * once, as the turn ends.
     */
    async findNew() {
      const now = await imagesIn(projectPath).finally(() => {
        running.delete(reported);
        if (running.size === 0) runningIn.delete(projectPath);
      });
      const found = [...now]
        .filter(
          ([name, held]) => !reported.has(name) && before.get(name) !== held,
        )
        .map(([name]) => name)
        .sort();
      for (const name of found) {
        report(name);
        await remember(name, null);
      }
      return found;
    },
  };
};
