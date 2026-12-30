// @ts-check
// An image edit: a message that changes one image of a collection. It travels
// in the message's `metadata.imageEdit`, so it survives the queue and a retry.
// The Host tells the agent which image to change and remembers what each new
// image was made from.
//
// Pure (no Node built-ins): the renderer and the Host both read it.
import { isImageFile } from "./image-files.js";

const FILE_LENGTH_MAX = 500;
const PROMPT_LENGTH_MAX = 4000;

/**
 * @typedef {object} ImageEdit
 * @property {string} file The image to change, relative to the collection.
 * @property {string} prompt What to change, in the user's words.
 */

/**
 * The image edit a message asks for, or null for any other message.
 * @param {unknown} metadata The message's metadata.
 * @returns {ImageEdit | null}
 */
export const readImageEdit = (metadata) => {
  const edit =
    metadata !== null && typeof metadata === "object"
      ? /** @type {Record<string, unknown>} */ (metadata).imageEdit
      : null;
  if (edit === null || typeof edit !== "object") return null;
  const { file, prompt } = /** @type {Record<string, unknown>} */ (edit);
  if (
    typeof file !== "string" ||
    file.length > FILE_LENGTH_MAX ||
    !isImageFile(file) ||
    // One line of the agent's instructions.
    /[\r\n]/.test(file)
  ) {
    return null;
  }
  return {
    file,
    prompt:
      typeof prompt === "string" ? prompt.slice(0, PROMPT_LENGTH_MAX) : "",
  };
};
