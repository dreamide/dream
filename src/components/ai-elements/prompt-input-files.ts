import type { FileUIPart } from "ai";
import { nanoid } from "nanoid";

type Attachment = FileUIPart & { id: string };

export const createAttachment = (file: File): Attachment => ({
  filename: file.name,
  id: nanoid(),
  mediaType: file.type,
  type: "file",
  url: URL.createObjectURL(file),
});

export const removeAttachment = (files: Attachment[], id: string) => {
  const found = files.find((file) => file.id === id);
  if (found?.url) URL.revokeObjectURL(found.url);
  return files.filter((file) => file.id !== id);
};

export const clearAttachments = (files: Attachment[]): Attachment[] => {
  for (const file of files) {
    if (file.url) URL.revokeObjectURL(file.url);
  }
  return [];
};

// Keep valid files in a mixed selection. Report only the first limit
// that rejects the entire batch, before applying the remaining capacity.
export const selectPromptFiles = (
  incoming: File[],
  accept?: string,
  maxFileSize?: number,
) => {
  const patterns = accept
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const accepted = !accept?.trim()
    ? incoming
    : incoming.filter((file) =>
        patterns?.some((pattern) =>
          pattern.endsWith("/*")
            ? file.type.startsWith(pattern.slice(0, -1))
            : file.type === pattern,
        ),
      );
  if (incoming.length && !accepted.length) return "accept";
  if (!maxFileSize) return accepted;
  const sized = accepted.filter((file) => file.size <= maxFileSize);
  return accepted.length && !sized.length ? "max_file_size" : sized;
};

export const limitPromptFiles = (
  files: File[],
  count: number,
  maxFiles?: number,
) =>
  typeof maxFiles === "number"
    ? files.slice(0, Math.max(0, maxFiles - count))
    : files;

export const convertBlobUrlToDataUrl = async (
  url: string,
): Promise<string | null> => {
  try {
    const response = await fetch(url);
    const blob = await response.blob();
    // FileReader uses callback-based API, wrapping in Promise is necessary
    // oxlint-disable-next-line eslint-plugin-promise(avoid-new)
    return new Promise((resolve) => {
      const reader = new FileReader();
      // oxlint-disable-next-line eslint-plugin-unicorn(prefer-add-event-listener)
      reader.onloadend = () => resolve(reader.result as string);
      // oxlint-disable-next-line eslint-plugin-unicorn(prefer-add-event-listener)
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
};
