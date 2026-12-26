export interface FileBuffer {
  diskContent: string;
  draftContent: string;
  status: "clean" | "dirty" | "saving" | "conflict";
  /** Why the last save failed, as thrown; null when it did not. */
  error: unknown;
}

export type FileBuffersState = Record<string, FileBuffer>;
export type FileLineEnding = "crlf" | "lf";

export const normalizeFileContentForEditor = (
  content: string,
  lineEnding: FileLineEnding,
) => (lineEnding === "crlf" ? content.replace(/\r\n/g, "\n") : content);

export const serializeEditorContent = (
  content: string,
  lineEnding: FileLineEnding,
) => (lineEnding === "crlf" ? content.replace(/\r?\n/g, "\r\n") : content);

export type FileBufferAction =
  | { type: "load"; key: string; content: string }
  | { type: "revalidate"; key: string; content: string }
  | { type: "edit"; key: string; content: string }
  | { type: "save-start"; key: string }
  | { type: "save-success"; key: string; content: string }
  | { type: "save-failure"; key: string; error: unknown }
  | { type: "save-conflict"; key: string; error: unknown }
  | { type: "discard"; key: string }
  | { type: "invalidate"; key: string }
  | { type: "refresh" };

/** A draft that differs from what was last read from or written to disk. */
export const isBufferDirty = (buffer: FileBuffer | null | undefined) =>
  Boolean(buffer && buffer.draftContent !== buffer.diskContent);

const cleanBuffer = (content: string): FileBuffer => ({
  diskContent: content,
  draftContent: content,
  status: "clean",
  error: null,
});

const editBuffer = (buffer: FileBuffer, draftContent: string): FileBuffer => {
  if (buffer.status === "saving") return buffer;
  if (buffer.status === "conflict") return { ...buffer, draftContent };
  return {
    ...buffer,
    draftContent,
    status: draftContent === buffer.diskContent ? "clean" : "dirty",
    error: null,
  };
};

const updateBuffer = (
  buffer: FileBuffer,
  action: Exclude<FileBufferAction, { type: "refresh" | "invalidate" }>,
): FileBuffer => {
  switch (action.type) {
    case "load":
      return buffer;
    case "revalidate":
      return buffer.status === "clean" && buffer.diskContent !== action.content
        ? cleanBuffer(action.content)
        : buffer;
    case "edit":
      return editBuffer(buffer, action.content);
    case "save-start":
      return buffer.status === "clean" || buffer.status === "saving"
        ? buffer
        : { ...buffer, status: "saving", error: null };
    case "save-success":
      return cleanBuffer(action.content);
    case "save-failure":
      return {
        ...buffer,
        status: isBufferDirty(buffer) ? "dirty" : "clean",
        error: action.error,
      };
    case "save-conflict":
      return { ...buffer, status: "conflict", error: action.error };
    case "discard":
      return { ...buffer, ...cleanBuffer(buffer.diskContent) };
  }
};

const keepDrafts = (state: FileBuffersState) => {
  const entries = Object.entries(state);
  const drafts = entries.filter(([, buffer]) => buffer.status !== "clean");
  return drafts.length === entries.length ? state : Object.fromEntries(drafts);
};

export const fileBuffersReducer = (
  state: FileBuffersState,
  action: FileBufferAction,
): FileBuffersState => {
  if (action.type === "refresh") return keepDrafts(state);
  const { key } = action;
  const buffer = state[key];
  // Only reads may create a buffer. Save results can arrive after a close.
  if (!buffer) {
    return action.type === "load" || action.type === "revalidate"
      ? { ...state, [key]: cleanBuffer(action.content) }
      : state;
  }
  if (action.type === "invalidate") {
    const next = { ...state };
    delete next[key];
    return next;
  }
  const next = updateBuffer(buffer, action);
  return next === buffer ? state : { ...state, [key]: next };
};
