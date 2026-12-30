// @ts-check
// Pure (no Node built-ins): the renderer and the Host both read it.

const IMAGE_FILE_PATTERN = /\.(?:png|jpe?g|webp|gif|avif)$/i;

/**
 * Whether a file name is one of the image types an agent creates.
 * @param {string} filePath
 */
export const isImageFile = (filePath) => IMAGE_FILE_PATTERN.test(filePath);
