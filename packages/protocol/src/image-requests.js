// @ts-check
// An image request: what a message sent from the Imagine view asks for beside
// its text. It travels in the message's `metadata.imageRequest`, so it
// survives the queue and a retry, and the Host turns it into instructions for
// the agent. Shape and count are asked for, never guaranteed: each agent's
// image tool decides.
//
// Pure (no Node built-ins): the renderer and the Host both read it.

/** @typedef {"square" | "landscape" | "portrait"} ImageShape */

/**
 * @typedef {object} ImageRequest
 * @property {ImageShape | null} shape `null` leaves it to the agent.
 * @property {number} count
 * @property {string[]} references Images in the Project's folder to edit or
 *   build on, relative to it.
 */

/** @type {readonly ImageShape[]} */
export const IMAGE_SHAPES = Object.freeze(["square", "landscape", "portrait"]);

export const IMAGE_COUNT_MAX = 4;

const IMAGE_REFERENCES_MAX = 8;

const IMAGE_FILE_PATTERN = /\.(?:png|jpe?g|webp|gif|avif)$/i;

/**
 * Whether a file name is one of the image types an agent creates.
 * @param {string} filePath
 */
export const isImageFile = (filePath) => IMAGE_FILE_PATTERN.test(filePath);

/** @param {unknown} value @returns {value is string} */
const isReference = (value) =>
  typeof value === "string" &&
  value.length <= 500 &&
  isImageFile(value) &&
  // One line of the instructions each.
  !/[\r\n]/.test(value);

/**
 * The image request of a message, or null for any other message.
 * @param {unknown} metadata The message's metadata.
 * @returns {ImageRequest | null}
 */
export const readImageRequest = (metadata) => {
  const request =
    metadata !== null && typeof metadata === "object"
      ? /** @type {Record<string, unknown>} */ (metadata).imageRequest
      : null;
  if (
    request === null ||
    typeof request !== "object" ||
    Array.isArray(request)
  ) {
    return null;
  }
  const { count, references, shape } = /** @type {Record<string, unknown>} */ (
    request
  );
  return {
    count:
      typeof count === "number" && Number.isInteger(count)
        ? Math.min(Math.max(count, 1), IMAGE_COUNT_MAX)
        : 1,
    references: Array.isArray(references)
      ? references.filter(isReference).slice(0, IMAGE_REFERENCES_MAX)
      : [],
    shape: IMAGE_SHAPES.find((known) => known === shape) ?? null,
  };
};
