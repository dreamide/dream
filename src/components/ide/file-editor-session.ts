/**
 * The Files panel's open files, one session per project, outside React.
 *
 * A session owns a project's file tabs, the buffer of each open text file
 * (what is on disk and the unsaved draft), how each was read, conflict
 * review state for 409 write conflicts, and a pending reveal for the editor.
 * `FileEditorSessions` coordinates dirty queries, batch saving (including
 * awaiting in-flight saves), and close confirmation across sessions without
 * module-level globals.
 */
import { type ApiClient, ApiError } from "@/lib/api-client";
import type { ProjectScope } from "@/lib/project-resource-cache";
import {
  type FileBufferAction,
  type FileBuffersState,
  type FileLineEnding,
  fileBuffersReducer,
  isBufferDirty,
} from "./file-buffers";
import {
  EMPTY_FILE_TABS,
  type FileTab,
  type FileTabsAction,
  type FileTabsState,
  fileTabsReducer,
} from "./file-tabs";
import type { ProjectFilePosition } from "./store/ide-store-types";

const IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "bmp",
  "ico",
  "avif",
]);

/** Images show as a picture, never as text in an editor. */
export const isImageFile = (filePath: string): boolean => {
  const extension = filePath.split(".").pop()?.toLowerCase() ?? "";
  return IMAGE_EXTENSIONS.has(extension);
};

/** Too large or binary: shown as a notice rather than an error. */
const isPreviewUnavailable = (error: unknown) =>
  error instanceof ApiError && (error.status === 413 || error.status === 415);

/** How an open file was read. */
export interface FileMetadata {
  projectPath: string;
  lineEnding: FileLineEnding;
  readOnlyReason: string | null;
  writable: boolean;
}

/** An open text file's read: under way, done, or why it could not be. */
export interface OpenFileRead {
  status: "loading" | "ready" | "unavailable" | "failed";
  metadata: FileMetadata | null;
  /** The read's failure: a notice when unavailable, an error when failed. */
  error: unknown;
}

/** Disk comparison state for a buffer in `conflict` status. */
export interface FileConflictReview {
  status: "loading" | "ready" | "failed";
  diskContent: string | null;
  error: unknown;
}

/** A position for the editor of one open file to select and scroll to. */
export interface FileReveal extends ProjectFilePosition {
  path: string;
  /** Also move keyboard focus into the editor. */
  focus: boolean;
  /** A new id reveals the same position again. */
  requestId: number;
}

export interface FileEditorSnapshot {
  activePath: string | null;
  tabs: readonly FileTab[];
  /** Keyed by path: disk content, the draft, and whether it is saving. */
  buffers: FileBuffersState;
  /** Keyed by path: each open text file's read. */
  reads: Readonly<Record<string, OpenFileRead>>;
  /** Keyed by path: active 409 disk-comparison state. */
  conflicts: Readonly<Record<string, FileConflictReview>>;
  reveal: FileReveal | null;
}

export interface OpenFileOptions {
  /** A tab of its own, rather than the preview tab the next open replaces. */
  pin?: boolean;
  position?: ProjectFilePosition;
  /** With a position: move keyboard focus into the editor too. */
  focus?: boolean;
}

export interface DirtyEditorFile {
  projectId: string;
  path: string;
  session: FileEditorSession;
  status: "dirty" | "saving" | "conflict";
}

export interface SaveDirtyResult {
  savedAll: boolean;
  hasConflicts: boolean;
  remaining: DirtyEditorFile[];
}

export interface DraftCloseRequest {
  projectId?: string;
  files: DirtyEditorFile[];
  saveAll(): Promise<SaveDirtyResult>;
  discard(): void;
  cancel(): void;
}

export interface FileEditorSession {
  getSnapshot(): FileEditorSnapshot;
  subscribe(listener: () => void): () => void;
  /** Shows a file (opening its tab if needed), optionally at a position. */
  open(path: string, options?: OpenFileOptions): void;
  /** Shows a file whose tab is already open. */
  activate(path: string): void;
  reorder(fromIndex: number, toIndex: number): void;
  /** Replaces a file's draft. A preview tab with unsaved changes is pinned. */
  edit(path: string, content: string): void;
  /**
   * Closes a tab and forgets the file, so reopening it reads disk. A file
   * with unsaved changes stays open and the answer is "confirm": the caller
   * asks, then calls `saveAndClose` or `discardAndClose`.
   */
  close(path: string): "closed" | "confirm";
  discardAndClose(path: string): void;
  /** Writes a dirty, writable file's draft. True only when it reached disk. */
  save(path: string): Promise<boolean>;
  /** Reads the current disk content of a conflicted file into `conflicts[path]`. */
  reviewConflict(path: string): Promise<boolean>;
  /** Dismisses the conflict-review comparison for `path`. */
  dismissConflictReview(path: string): void;
  /** Overwrites disk with the draft after reviewing `conflicts[path]`. */
  overwriteConflict(path: string): Promise<boolean>;
  /** Saves, then closes; on failure the tab stays and shows the error. */
  saveAndClose(path: string): Promise<boolean>;
  /** Drops the file's draft and reads it from disk again. */
  reload(path: string): void;
  /** Close only clean tabs when a file disappears. */
  forgetMissing(path: string): void;
}

export interface FileEditorSessionDependencies {
  api: Pick<ApiClient, "readProjectFile" | "writeProjectFile">;
  /**
   * The project's folder on its Host (`projectScope`), or null when it is
   * no longer open. Reads and writes go to that Host, even when another
   * Project has the same path on another Host.
   */
  getProjectScope: (projectId: string) => ProjectScope | null;
  /** A file was written: the project's git state changed. */
  onSaved?: (projectId: string) => void;
}

export interface FileEditorSessions {
  /** The project's session, created on first use. */
  session(projectId: string): FileEditorSession;
  /** Subscribes to changes across any session or active close confirmation. */
  subscribe(listener: () => void): () => void;
  /**
   * The project's files changed on disk: files without unsaved changes are
   * read again when shown; drafts stay.
   */
  refresh(projectId: string): void;
  /** Close tabs from the previous folder, retaining any unsaved drafts. */
  folderChanged(projectId: string): void;
  dirty(projectId?: string): DirtyEditorFile[];
  /** Awaits in-flight saves and writes every dirty buffer in scope. */
  saveDirty(projectId?: string): Promise<SaveDirtyResult>;
  /** Registers the UI adapter that prompts when closing with unsaved drafts. */
  setCloseConfirmer(
    show: ((request: DraftCloseRequest | null) => void) | null,
  ): () => void;
  /**
   * Confirms closing `projectId` (or all open projects). Returns `true`
   * immediately when clean, `false` when another prompt is already open or no
   * confirmer is mounted, or resolves once the user saves, discards, or cancels.
   */
  confirmClose(projectId?: string): boolean | Promise<boolean>;
  /** The project is no longer open: its session and drafts go. */
  drop(projectId: string): void;
}

export const EMPTY_FILE_EDITOR_SNAPSHOT: FileEditorSnapshot = {
  activePath: null,
  buffers: {},
  conflicts: {},
  reads: {},
  reveal: null,
  tabs: [],
};

const omit = <T>(record: Readonly<Record<string, T>>, key: string) => {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
};

const metadataEqual = (a: FileMetadata | null, b: FileMetadata | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.projectPath === b.projectPath &&
    a.lineEnding === b.lineEnding &&
    a.readOnlyReason === b.readOnlyReason &&
    a.writable === b.writable);

type InternalSession = FileEditorSession & {
  refresh(): void;
  folderChanged(): void;
  waitForSaving(path: string): Promise<boolean> | undefined;
};

const createSession = (
  projectId: string,
  deps: FileEditorSessionDependencies,
  onAnyChange: () => void,
): InternalSession => {
  let tabState: FileTabsState = EMPTY_FILE_TABS;
  let buffers: FileBuffersState = {};
  let reads: Readonly<Record<string, OpenFileRead>> = {};
  let conflicts: Readonly<Record<string, FileConflictReview>> = {};
  let reveal: FileReveal | null = null;
  let revealCount = 0;
  let snapshot = EMPTY_FILE_EDITOR_SNAPSHOT;
  const listeners = new Set<() => void>();
  // The read under way for each path; a result for any other is stale.
  const pendingReads = new Map<string, symbol>();
  const pendingConflictReads = new Map<string, symbol>();
  const savingPromises = new Map<string, Promise<boolean>>();

  const emit = () => {
    snapshot = {
      activePath: tabState.activePath,
      buffers,
      conflicts,
      reads,
      reveal,
      tabs: tabState.tabs,
    };
    for (const listener of listeners) listener();
    onAnyChange();
  };

  const reduceBuffers = (action: FileBufferAction) => {
    buffers = fileBuffersReducer(buffers, action);
  };

  const setRead = (path: string, read: OpenFileRead) => {
    reads = { ...reads, [path]: read };
  };

  const setConflict = (path: string, review: FileConflictReview) => {
    conflicts = { ...conflicts, [path]: review };
  };

  const clearConflict = (path: string) => {
    pendingConflictReads.delete(path);
    conflicts = omit(conflicts, path);
  };

  /** Drops what is held for a file; a read under way for it is ignored. */
  const forget = (path: string) => {
    pendingReads.delete(path);
    clearConflict(path);
    reduceBuffers({ type: "invalidate", key: path });
    reads = omit(reads, path);
  };

  const read = (path: string, { background = false } = {}) => {
    const scope = deps.getProjectScope(projectId);
    if (!scope) return;
    const token = Symbol(path);
    pendingReads.set(path, token);
    if (!background) {
      setRead(path, { error: null, metadata: null, status: "loading" });
    }

    const settle = (apply: () => boolean) => {
      if (pendingReads.get(path) !== token) return;
      pendingReads.delete(path);
      if (apply()) emit();
    };
    deps.api
      .readProjectFile(
        { filePath: path, projectPath: scope.projectPath },
        { hostId: scope.hostId },
      )
      .then(
        (payload) =>
          settle(() => {
            const nextMetadata: FileMetadata = {
              projectPath: scope.projectPath,
              lineEnding: payload.lineEnding,
              readOnlyReason: payload.readOnlyReason,
              writable: payload.writable,
            };
            if (background) {
              const current = buffers[path];
              // The user started editing while the background refresh was in
              // flight: keep their draft and disk baseline intact.
              if (current && current.status !== "clean") return false;
              const prevBuffers = buffers;
              reduceBuffers({
                type: "revalidate",
                key: path,
                content: payload.content,
              });
              const prevRead = reads[path];
              const readChanged =
                prevRead?.status !== "ready" ||
                !metadataEqual(prevRead.metadata, nextMetadata);
              if (readChanged) {
                setRead(path, {
                  error: null,
                  metadata: nextMetadata,
                  status: "ready",
                });
              }
              return buffers !== prevBuffers || readChanged;
            }
            reduceBuffers({
              type: "load",
              key: path,
              content: payload.content,
            });
            setRead(path, {
              error: null,
              metadata: nextMetadata,
              status: "ready",
            });
            return true;
          }),
        (error: unknown) =>
          settle(() => {
            if (background) {
              const current = buffers[path];
              if (current && current.status !== "clean") return false;
              reduceBuffers({ type: "invalidate", key: path });
            }
            setRead(path, {
              error,
              metadata: null,
              status: isPreviewUnavailable(error) ? "unavailable" : "failed",
            });
            return true;
          }),
      );
  };

  /**
   * The showing file is read if nothing is held for it yet, or its last
   * read failed (showing it again retries).
   */
  const readActive = () => {
    const path = tabState.activePath;
    if (!path || isImageFile(path) || buffers[path]) return;
    const status = reads[path]?.status;
    if (status && status !== "failed") return;
    read(path);
  };

  const reduceTabs = (action: FileTabsAction) => {
    const next = fileTabsReducer(tabState, action);
    if (next === tabState) return false;
    tabState = next;
    return true;
  };

  /** Closes a tab and forgets its file, plus any preview it replaced. */
  const closeTab = (path: string) => {
    reduceTabs({ type: "close", path });
    forget(path);
    readActive();
    emit();
  };

  const reviewConflict = async (path: string): Promise<boolean> => {
    const scope = deps.getProjectScope(projectId);
    if (!scope) {
      setConflict(path, {
        diskContent: null,
        error: new Error("Project unavailable"),
        status: "failed",
      });
      emit();
      return false;
    }
    const token = Symbol(`conflict:${path}`);
    pendingConflictReads.set(path, token);
    setConflict(path, {
      diskContent: conflicts[path]?.diskContent ?? null,
      error: null,
      status: "loading",
    });
    emit();
    try {
      const payload = await deps.api.readProjectFile(
        { filePath: path, projectPath: scope.projectPath },
        { hostId: scope.hostId },
      );
      if (pendingConflictReads.get(path) !== token) return false;
      pendingConflictReads.delete(path);
      setConflict(path, {
        diskContent: payload.content,
        error: null,
        status: "ready",
      });
      emit();
      return true;
    } catch (error) {
      if (pendingConflictReads.get(path) !== token) return false;
      pendingConflictReads.delete(path);
      setConflict(path, {
        diskContent: null,
        error,
        status: "failed",
      });
      emit();
      return false;
    }
  };

  const writeBuffer = (
    path: string,
    expectedContent: string,
    expectedStatus: "dirty" | "conflict",
  ): Promise<boolean> => {
    const scope = deps.getProjectScope(projectId);
    const buffer = buffers[path];
    if (
      !scope ||
      !buffer ||
      buffer.status !== expectedStatus ||
      !reads[path]?.metadata?.writable
    ) {
      return Promise.resolve(false);
    }

    // Another window can change the folder while this one has a draft.
    // Even matching disk content there does not make it the same file.
    if (reads[path].metadata.projectPath !== scope.projectPath) {
      reduceBuffers({
        type: "save-failure",
        key: path,
        error: new Error(
          "The project folder changed. Copy your edits before reloading the file.",
        ),
      });
      emit();
      return Promise.resolve(false);
    }
    reduceBuffers({ type: "save-start", key: path });
    const saving = buffers[path];
    emit();

    const promise = (async () => {
      try {
        const payload = await deps.api.writeProjectFile(
          {
            content: buffer.draftContent,
            expectedContent,
            filePath: path,
            projectPath: scope.projectPath,
          },
          { hostId: scope.hostId },
        );
        if (buffers[path] !== saving) return false;
        clearConflict(path);
        reduceBuffers({
          type: "save-success",
          key: path,
          content: payload.content,
        });
        emit();
        deps.onSaved?.(projectId);
        return true;
      } catch (error) {
        if (buffers[path] !== saving) return false;
        const isConflict = error instanceof ApiError && error.status === 409;
        reduceBuffers({
          // 409: the file changed on disk since it was read.
          type: isConflict ? "save-conflict" : "save-failure",
          key: path,
          error,
        });
        emit();
        // On a second 409 during overwrite, refresh the compared disk view so
        // the user never sees stale disk content.
        if (isConflict && expectedStatus === "conflict" && conflicts[path]) {
          void reviewConflict(path);
        }
        return false;
      }
    })();

    const tracked = promise.finally(() => {
      if (savingPromises.get(path) === tracked) savingPromises.delete(path);
    });
    savingPromises.set(path, tracked);
    return tracked;
  };

  const session: InternalSession = {
    getSnapshot: () => snapshot,

    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    open: (path, options = {}) => {
      const replaced = tabState.tabs.find((tab) => !tab.pinned)?.path;
      reduceTabs({ type: options.pin ? "pin" : "preview", path });
      // A preview tab another file took over is closed: forget its file.
      if (
        replaced &&
        replaced !== path &&
        !tabState.tabs.some((tab) => tab.path === replaced)
      ) {
        forget(replaced);
      }
      if (options.position) {
        revealCount += 1;
        reveal = {
          ...options.position,
          focus: options.focus ?? false,
          path,
          requestId: revealCount,
        };
      }
      readActive();
      emit();
    },

    activate: (path) => {
      if (!reduceTabs({ type: "activate", path })) return;
      readActive();
      emit();
    },

    reorder: (fromIndex, toIndex) => {
      if (reduceTabs({ type: "reorder", fromIndex, toIndex })) emit();
    },

    edit: (path, content) => {
      const before = buffers;
      reduceBuffers({ type: "edit", key: path, content });
      if (buffers === before) return;
      // A draft is never silently swapped out by the next single-click.
      const tab = tabState.tabs.find((item) => item.path === path);
      if (tab && !tab.pinned && isBufferDirty(buffers[path])) {
        reduceTabs({ type: "pin", path });
      }
      emit();
    },

    close: (path) => {
      if (isBufferDirty(buffers[path])) return "confirm";
      closeTab(path);
      return "closed";
    },

    discardAndClose: (path) => closeTab(path),

    save: (path) => {
      const buffer = buffers[path];
      if (!buffer) return Promise.resolve(false);
      return writeBuffer(path, buffer.diskContent, "dirty");
    },

    reviewConflict,

    dismissConflictReview: (path) => {
      if (!conflicts[path] && !pendingConflictReads.has(path)) return;
      clearConflict(path);
      emit();
    },

    overwriteConflict: (path) => {
      const review = conflicts[path];
      if (review?.status !== "ready" || review.diskContent === null) {
        return Promise.resolve(false);
      }
      return writeBuffer(path, review.diskContent, "conflict");
    },

    saveAndClose: async (path) => {
      if (await session.save(path)) {
        closeTab(path);
        return true;
      }
      session.activate(path);
      return false;
    },

    reload: (path) => {
      forget(path);
      if (tabState.activePath === path) readActive();
      emit();
    },

    forgetMissing: (path) => {
      const buffer = buffers[path];
      if (buffer?.status === "saving") return;
      if (!isBufferDirty(buffer)) return closeTab(path);
      if (!buffer.error) {
        reduceBuffers({
          type: "save-failure",
          key: path,
          error: new Error("File no longer found on disk."),
        });
        emit();
      }
    },

    waitForSaving: (path) => savingPromises.get(path),

    folderChanged: () => {
      // Keep the session handle live for mounted subscribers. A draft may
      // still be open if another client changed the folder.
      reveal = null;
      for (const { path } of tabState.tabs) {
        if (
          isBufferDirty(buffers[path]) ||
          buffers[path]?.status === "saving"
        ) {
          clearConflict(path);
          pendingReads.delete(path);
          continue;
        }
        reduceTabs({ type: "close", path });
        forget(path);
      }
      emit();
    },

    refresh: () => {
      const prevBuffers = buffers;
      const prevReads = reads;
      const activePath = tabState.activePath;
      const activeClean =
        activePath &&
        !isImageFile(activePath) &&
        buffers[activePath]?.status === "clean"
          ? activePath
          : null;
      const keptActive = activeClean ? buffers[activeClean] : null;
      const hadOtherClean = Object.entries(prevBuffers).some(
        ([path, buffer]) => path !== activeClean && buffer.status === "clean",
      );
      if (hadOtherClean) {
        reduceBuffers({ type: "refresh" });
        if (activeClean && keptActive) {
          // Keep the active clean buffer visible while re-reading in the
          // background so the editor does not unmount or flash a spinner.
          buffers = { ...buffers, [activeClean]: keptActive };
        }
      }
      // A read under way may have started before the change; read again.
      for (const [path, entry] of Object.entries(reads)) {
        if (path === activeClean && entry.status === "ready") continue;
        if (!buffers[path] || entry.status !== "ready") {
          pendingReads.delete(path);
          reads = omit(reads, path);
        }
      }
      if (activeClean) {
        read(activeClean, { background: true });
      } else {
        readActive();
      }
      if (buffers !== prevBuffers || reads !== prevReads) emit();
    },
  };
  return session;
};

export const createFileEditorSessions = (
  deps: FileEditorSessionDependencies,
): FileEditorSessions => {
  const sessions = new Map<string, InternalSession>();
  const listeners = new Set<() => void>();
  let confirmer: ((request: DraftCloseRequest | null) => void) | null = null;
  let pendingClose: {
    projectId?: string;
    finish: (approved: boolean) => void;
    request: DraftCloseRequest;
  } | null = null;

  const notify = () => {
    if (pendingClose) {
      pendingClose.request.files = dirty(pendingClose.projectId);
    }
    for (const listener of listeners) listener();
  };

  const dirty = (only?: string): DirtyEditorFile[] =>
    Array.from(sessions).flatMap(([projectId, session]) =>
      only !== undefined && projectId !== only
        ? []
        : Object.entries(session.getSnapshot().buffers)
            .filter(
              ([, buffer]) =>
                isBufferDirty(buffer) || buffer.status === "saving",
            )
            .map(([path, buffer]) => ({
              path,
              projectId,
              session,
              status: buffer.status as "dirty" | "saving" | "conflict",
            })),
    );

  const saveDirty = async (projectId?: string): Promise<SaveDirtyResult> => {
    const targets = dirty(projectId);
    for (const target of targets) {
      const internal = sessions.get(target.projectId);
      if (!internal) continue;
      const inFlight = internal.waitForSaving(target.path);
      if (inFlight) {
        await inFlight;
        continue;
      }
      if (internal.getSnapshot().buffers[target.path]?.status === "dirty") {
        await internal.save(target.path);
      }
    }
    const remaining = dirty(projectId);
    return {
      hasConflicts: remaining.some((file) => file.status === "conflict"),
      remaining,
      savedAll: remaining.length === 0,
    };
  };

  return {
    session: (projectId) => {
      let session = sessions.get(projectId);
      if (!session) {
        session = createSession(projectId, deps, notify);
        sessions.set(projectId, session);
      }
      return session;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    refresh: (projectId) => sessions.get(projectId)?.refresh(),
    folderChanged: (projectId) => sessions.get(projectId)?.folderChanged(),

    dirty,

    saveDirty,

    setCloseConfirmer(show) {
      confirmer = show;
      return () => {
        if (confirmer === show) confirmer = null;
        if (pendingClose) {
          const active = pendingClose;
          pendingClose = null;
          active.finish(false);
        }
      };
    },

    confirmClose(projectId) {
      const files = dirty(projectId);
      if (!files.length) return true;
      if (!confirmer || pendingClose) return false;
      const show = confirmer;
      return new Promise<boolean>((resolve) => {
        const finish = (approved: boolean) => {
          if (pendingClose?.finish === finish) pendingClose = null;
          show(null);
          resolve(approved);
        };
        const request: DraftCloseRequest = {
          cancel: () => finish(false),
          discard: () => finish(true),
          files,
          projectId,
          saveAll: async () => {
            const result = await saveDirty(projectId);
            if (result.savedAll) finish(true);
            else {
              request.files = result.remaining;
              notify();
            }
            return result;
          },
        };
        pendingClose = { finish, projectId, request };
        show(request);
      });
    },

    drop: (projectId) => {
      if (sessions.delete(projectId)) notify();
    },
  };
};
