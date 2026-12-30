// What an agent is told in a Project of kind `dream.image`: a folder of
// images, and how the ones it creates get there.

/**
 * Codex and Grok Build report each image they create, and the Host saves it.
 * Antigravity reports none, so it has to put the file in the folder itself.
 */
const SELF_SAVING_PROVIDERS = new Set(["antigravity"]);

/**
 * @param {string} provider
 * @param {import("@dream/protocol/image-edits.js").ImageEdit | null} [edit]
 */
export const formatImageInstructions = (provider, edit = null) =>
  [
    "The current folder is a collection of images. When asked to create or change an image:",
    "- Use your image generation tool, not code or drawing scripts.",
    "- An image mentioned with @ is in the current folder: edit it or build on it.",
    "- Make each requested variation a separate image. Never overwrite an existing file.",
    SELF_SAVING_PROVIDERS.has(provider)
      ? "- Wait for every image to finish, then save it in the current folder."
      : "- Finished images are saved in the current folder automatically. Do not copy, move or save them yourself, or mention where they are.",
    "- If you cannot create images, say why in one sentence instead of making something else.",
    ...(edit
      ? [
          `This message edits one image: ${edit.file}`,
          "- Give that file to your image tool as the source, not an earlier or later version of it.",
          "- Change only what is asked for. Keep everything else as it is, the size and shape included.",
          "- Make one new image, unless more are asked for.",
        ]
      : []),
  ].join("\n");
