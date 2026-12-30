// What an agent is told in a Project of kind `dream.image`: a folder of
// images, and how the ones it creates get there.

/**
 * Codex and Grok Build report each image they create, and the Host saves it.
 * Antigravity reports none, so it has to put the file in the folder itself.
 */
const SELF_SAVING_PROVIDERS = new Set(["antigravity"]);

/** @param {string} provider */
export const formatImageInstructions = (provider) =>
  [
    "The current folder is a collection of images. When asked to create or change an image:",
    "- Use your image generation tool, not code or drawing scripts.",
    "- An image mentioned with @ is in the current folder: edit it or build on it.",
    "- Make each requested variation a separate image. Never overwrite an existing file.",
    SELF_SAVING_PROVIDERS.has(provider)
      ? "- Wait for every image to finish, then save it in the current folder."
      : "- Finished images are saved in the current folder automatically. Do not copy, move or save them yourself, or mention where they are.",
    "- If you cannot create images, say why in one sentence instead of making something else.",
  ].join("\n");
