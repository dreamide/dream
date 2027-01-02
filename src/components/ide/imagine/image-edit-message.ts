import type { SerializedComposerDraft } from "../chat/composer-draft";

/** How an edit's message starts, including when it is queued. */
export const imageMention = (file: string) => `@${file} `;

/** Prepend the source only after picked mentions in the prompt are resolved. */
export function imageEditMessage(file: string, draft: SerializedComposerDraft) {
  const prompt = draft.text.trim();
  const separator = file.lastIndexOf("/");
  return {
    ...draft,
    imageEdit: { file, prompt },
    text: `${imageMention(file)}${prompt}`,
    references: [
      {
        kind: "file" as const,
        name: file.slice(separator + 1),
        parentPath: file.slice(0, Math.max(separator, 0)),
        path: file,
      },
      ...draft.references.filter((reference) => reference.path !== file),
    ],
  };
}
