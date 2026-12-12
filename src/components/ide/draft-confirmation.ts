import type { FileEditorSessions } from "./file-editor-session";
export type DraftRequest = {
  files: ReturnType<FileEditorSessions["dirty"]>;
  projectId?: string;
  finish(approved: boolean): void;
};
let ask: ((request: DraftRequest) => void) | undefined;
let pending: DraftRequest | undefined;

export function listenForDrafts(show: (request: DraftRequest) => void) {
  ask = show;
  return () => {
    ask = undefined;
    pending?.finish(false);
  };
}

export function confirmDrafts(
  sessions: FileEditorSessions,
  projectId?: string,
) {
  const files = sessions.dirty(projectId);
  if (!files.length) return true;
  if (!ask || pending) return false;
  const show = ask;
  return new Promise<boolean>((resolve) => {
    pending = {
      files,
      projectId,
      finish(approved) {
        pending = undefined;
        resolve(approved);
      },
    };
    show(pending);
  });
}
