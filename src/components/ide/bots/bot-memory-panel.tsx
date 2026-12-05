// A Bot's memory, on its Memory right-panel view (GLOSSARY.md, Bot):
// its memory index (memory/MEMORY.md) and the topic files it keeps under
// memory/, each opened directly in the code editor and saved in place.
// The Bot writes them with its own file tools, so clean files follow its
// refreshes while unsaved drafts stay put; a save is refused when the Bot
// changed the file since it was opened.
import { Brain, FileText, Save, Search, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  lazy,
  type KeyboardEvent as ReactKeyboardEvent,
  Suspense,
  useCallback,
  useMemo,
  useReducer,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { ApiError, apiClient, getApiErrorMessage } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { getProjectHostId } from "../../../../electron/shared/persisted-state-codec.js";
import {
  type FileBuffer,
  type FileBufferAction,
  type FileBuffersState,
  fileBuffersReducer,
  isBufferDirty,
} from "../file-buffers";
import { useIdeStore } from "../ide-store";
import { projectResourceKey, useProjectResource } from "../project-resources";
import { useShortcutMatcher } from "../shortcuts/shortcuts";
import { tabSurfaceClassName } from "../tab-styles";
import { WordWrapToggle } from "../word-wrap-toggle";
import { BotPanelHeaderActions } from "./bot-panel-frame";

const FileCodeEditor = lazy(() => import("../file-code-editor"));

const MEMORY_DIRECTORY = "memory";
export const MEMORY_INDEX = "memory/MEMORY.md";
/** How much of the index a turn is given (electron/host/bot-context.js). */
export const MEMORY_INDEX_MAX_BYTES = 8 * 1024;
/** How many memory files are listed. */
const LISTED_FILES = 500;

/**
 * The memory files to list, the index first and then the topic files by
 * path. The index is listed even before the Bot's home has one.
 */
export const memoryFilesOf = (files: readonly string[]): string[] => [
  MEMORY_INDEX,
  ...files
    .filter(
      (file) =>
        file !== MEMORY_INDEX && file.startsWith(`${MEMORY_DIRECTORY}/`),
    )
    .sort((a, b) => a.localeCompare(b)),
];

/** A topic file's name to show: its path under memory/, without `.md`. */
export const memoryTopicName = (file: string) =>
  file.slice(MEMORY_DIRECTORY.length + 1).replace(/\.md$/i, "");

export type MemoryBufferAction =
  | FileBufferAction
  | {
      type: "edit-from-disk";
      key: string;
      diskContent: string;
      content: string;
    };

/**
 * Extends `fileBuffersReducer` with `edit-from-disk`, which seeds (or updates
 * a stale clean buffer from) `diskContent` before applying an edit.
 */
export const memoryBuffersReducer = (
  state: FileBuffersState,
  action: MemoryBufferAction,
): FileBuffersState => {
  if (action.type !== "edit-from-disk") {
    return fileBuffersReducer(state, action);
  }
  const existing = state[action.key];
  let seeded = state;
  if (
    !existing ||
    (existing.status === "clean" && existing.diskContent !== action.diskContent)
  ) {
    seeded = fileBuffersReducer(
      existing
        ? fileBuffersReducer(state, { key: action.key, type: "invalidate" })
        : state,
      { content: action.diskContent, key: action.key, type: "load" },
    );
  }
  return fileBuffersReducer(seeded, {
    content: action.content,
    key: action.key,
    type: "edit",
  });
};

/**
 * The buffer to show for `filePath`: dirty, saving, and conflicted drafts stay
 * put until saved or reloaded, while a clean buffer follows fresh disk content.
 */
export const resolveMemoryBuffer = (
  buffers: FileBuffersState,
  filePath: string,
  diskContent: string | null,
  fresh = true,
): FileBuffer | null => {
  const stored = buffers[filePath];
  if (
    stored &&
    (stored.status !== "clean" ||
      diskContent === null ||
      !fresh ||
      stored.diskContent === diskContent)
  ) {
    return stored;
  }
  if (diskContent === null) {
    return null;
  }
  return {
    diskContent,
    draftContent: diskContent,
    error: null,
    status: "clean",
  };
};

export const BotMemoryTab = ({
  active,
  name,
  project,
}: {
  /** Whether it is on screen; it is read only then. */
  active: boolean;
  /** The Bot's name, for the words around its memory. */
  name: string;
  project: ProjectConfig;
}) => {
  const t = useTranslations("bots");
  const panelsT = useTranslations("panels");
  const uiT = useTranslations("ui");
  const bumpFilesRefresh = useIdeStore(
    (state) => state.bumpProjectFilesRefreshKey,
  );
  const hostId = getProjectHostId(project);
  const [selected, setSelected] = useState(MEMORY_INDEX);
  const [buffers, dispatch] = useReducer(memoryBuffersReducer, {});
  const [wordWrap, setWordWrap] = useState(true);
  const [editorSearchRequest, setEditorSearchRequest] = useState(0);
  const [isEditorSearchOpen, setIsEditorSearchOpen] = useState(false);
  const [reloadingFile, setReloadingFile] = useState<string | null>(null);
  const [reloadVersion, setReloadVersion] = useState(0);

  const list = useProjectResource(
    projectResourceKey("projectFiles", project.path, {
      hostId,
      params: { directory: MEMORY_DIRECTORY, maxResults: LISTED_FILES },
    }),
    { active },
  );
  const files = useMemo(
    () => memoryFilesOf(list.data?.files ?? []),
    [list.data],
  );
  // A topic file the Bot removed falls back to the index.
  const shown = files.includes(selected) ? selected : MEMORY_INDEX;
  const isIndex = shown === MEMORY_INDEX;
  const labelOf = (filePath: string) =>
    filePath === MEMORY_INDEX ? t("memory") : memoryTopicName(filePath);

  const file = useProjectResource(
    projectResourceKey("projectFileText", project.path, {
      hostId,
      params: { filePath: shown },
    }),
    { active },
  );
  const diskContent = file.data?.content ?? null;
  const activeBuffer =
    reloadingFile === shown
      ? null
      : resolveMemoryBuffer(buffers, shown, diskContent, file.fresh);
  const writable = file.data?.writable ?? false;
  const isDirty = isBufferDirty(activeBuffer);
  const isSaving = activeBuffer?.status === "saving";
  const canSave = Boolean(
    activeBuffer && activeBuffer.status === "dirty" && writable,
  );

  const indexText = activeBuffer?.draftContent ?? diskContent;
  const indexBytes = useMemo(
    () =>
      isIndex && indexText !== null
        ? new TextEncoder().encode(indexText).length
        : 0,
    [indexText, isIndex],
  );
  const indexTooLong =
    isIndex && indexText !== null && indexBytes > MEMORY_INDEX_MAX_BYTES;

  const saveError = activeBuffer?.error
    ? activeBuffer.status === "conflict"
      ? t("memoryChanged", { name })
      : getApiErrorMessage(activeBuffer.error, t("unableToSaveMemory"))
    : null;

  const select = (next: string) => {
    setSelected(next);
    setEditorSearchRequest(0);
    setIsEditorSearchOpen(false);
  };

  const save = useCallback(async () => {
    const targetFile = shown;
    if (!activeBuffer || activeBuffer.status !== "dirty" || !writable) {
      return;
    }
    const { diskContent: expectedContent, draftContent } = activeBuffer;
    dispatch({ key: targetFile, type: "save-start" });
    try {
      const payload = await apiClient.writeProjectFile(
        {
          content: draftContent,
          expectedContent,
          filePath: targetFile,
          projectPath: project.path,
        },
        { hostId },
      );
      bumpFilesRefresh(project.id);
      dispatch({
        content: payload.content,
        key: targetFile,
        type: "save-success",
      });
    } catch (error) {
      dispatch({
        error,
        key: targetFile,
        type:
          error instanceof ApiError && error.status === 409
            ? "save-conflict"
            : "save-failure",
      });
    }
  }, [
    activeBuffer,
    bumpFilesRefresh,
    hostId,
    project.id,
    project.path,
    shown,
    writable,
  ]);

  const reload = useCallback(async () => {
    const targetFile = shown;
    setReloadingFile(targetFile);
    dispatch({ key: targetFile, type: "invalidate" });
    try {
      await file.refresh();
      setReloadVersion((current) => current + 1);
    } finally {
      setReloadingFile((current) => (current === targetFile ? null : current));
    }
  }, [file, shown]);

  const isSaveShortcut = useShortcutMatcher("saveFile");
  const handleEditorKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (isSaveShortcut(event.nativeEvent)) {
        event.preventDefault();
        void save();
      }
    },
    [isSaveShortcut, save],
  );

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <BotPanelHeaderActions>
        <WordWrapToggle onPressedChange={setWordWrap} pressed={wordWrap} />
      </BotPanelHeaderActions>

      <div className="flex shrink-0 items-center gap-2 border-surface-200 border-b bg-surface-50 px-3 py-1.5 dark:border-surface-800 dark:bg-surface-900">
        <nav
          aria-label={t("memory")}
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5"
        >
          {files.map((item) => (
            <MemoryFilePill
              dirty={isBufferDirty(buffers[item])}
              key={item}
              label={labelOf(item)}
              onSelect={() => select(item)}
              path={item}
              selected={shown === item}
              unsavedTitle={panelsT("unsavedChanges")}
            />
          ))}
        </nav>

        <div className="flex shrink-0 items-center gap-1">
          <Button
            aria-label={uiT("searchCurrentFile")}
            aria-pressed={isEditorSearchOpen}
            className={
              isEditorSearchOpen
                ? "bg-muted text-foreground"
                : "text-muted-foreground"
            }
            disabled={!activeBuffer}
            onClick={() => setEditorSearchRequest((current) => current + 1)}
            size="icon-xs"
            title={uiT("searchCurrentFile")}
            type="button"
            variant="ghost"
          >
            <Search className="size-3.5" />
          </Button>
          <Button
            className={isDirty ? undefined : "text-muted-foreground"}
            disabled={!canSave}
            onClick={() => void save()}
            size="xs"
            title={t("save")}
            type="button"
            variant={isDirty ? "accent-subtle" : "ghost"}
          >
            {isSaving ? (
              <Spinner className="size-3" />
            ) : (
              <Save className="size-3" />
            )}
            {isSaving ? t("saving") : t("save")}
          </Button>
        </div>
      </div>

      {indexTooLong ? (
        <p className="flex shrink-0 items-start gap-2 border-amber-500/20 border-b bg-amber-500/10 px-3 py-2 text-amber-600 text-xs dark:text-amber-400">
          <TriangleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>{t("memoryIndexTooLong", { name })}</span>
        </p>
      ) : null}

      {file.data?.readOnlyReason ? (
        <div className="shrink-0 border-amber-500/30 border-b bg-amber-500/10 px-3 py-2 text-amber-800 text-xs dark:text-amber-200">
          {file.data.readOnlyReason}
        </div>
      ) : null}

      {saveError ? (
        <div
          className="flex shrink-0 items-center justify-between gap-3 border-destructive-border border-b bg-destructive-surface-muted px-3 py-2 text-destructive text-xs"
          role="alert"
        >
          <div>
            <div>{saveError}</div>
            {activeBuffer?.status === "conflict" ? (
              <div className="mt-1 font-medium">
                {panelsT("reloadDraftWarning")}
              </div>
            ) : null}
          </div>
          {activeBuffer?.status === "conflict" ? (
            <Button
              className="shrink-0"
              onClick={() => void reload()}
              size="xs"
              type="button"
              variant="outline"
            >
              {panelsT("reloadFromDisk")}
            </Button>
          ) : null}
        </div>
      ) : null}

      <div
        className="min-h-0 flex-1 overflow-hidden bg-background text-foreground"
        onKeyDownCapture={handleEditorKeyDown}
      >
        {file.error && !activeBuffer ? (
          <div className="p-3">
            <div
              className="rounded-md border border-destructive-border bg-destructive-surface-muted px-3 py-2 text-destructive text-sm"
              role="alert"
            >
              {t("unableToLoadMemory")}
            </div>
          </div>
        ) : !activeBuffer ? (
          <div className="flex h-full items-center justify-center">
            <Spinner className="size-4 text-muted-foreground" />
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center">
                <Spinner className="size-4 text-muted-foreground" />
              </div>
            }
          >
            <FileCodeEditor
              disabled={isSaving || !writable}
              filePath={shown}
              key={`${shown}:${reloadVersion}`}
              lineEnding={
                file.data?.lineEnding ??
                (activeBuffer.diskContent.includes("\r\n") ? "crlf" : "lf")
              }
              lineNumbers={false}
              onChange={(nextContent) =>
                dispatch({
                  content: nextContent,
                  diskContent: activeBuffer.diskContent,
                  key: shown,
                  type: "edit-from-disk",
                })
              }
              onSearchOpenChange={setIsEditorSearchOpen}
              searchRequest={editorSearchRequest}
              value={activeBuffer.draftContent}
              wordWrap={wordWrap}
            />
          </Suspense>
        )}
      </div>
    </div>
  );
};

const MemoryFilePill = ({
  dirty,
  label,
  onSelect,
  path,
  selected,
  unsavedTitle,
}: {
  dirty: boolean;
  label: string;
  onSelect: () => void;
  path: string;
  selected: boolean;
  unsavedTitle: string;
}) => {
  const Icon = path === MEMORY_INDEX ? Brain : FileText;

  return (
    <button
      aria-current={selected ? "true" : undefined}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 px-2.5 py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        tabSurfaceClassName(selected),
        selected && "font-medium shadow-xs",
      )}
      onClick={onSelect}
      title={path}
      type="button"
    >
      {dirty ? (
        <span
          className="size-2 shrink-0 rounded-full bg-amber-500"
          title={unsavedTitle}
        />
      ) : (
        <Icon aria-hidden className="size-3 shrink-0" />
      )}
      <span className="truncate">{label}</span>
    </button>
  );
};
