import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import { FileIcon, Files, Save, Search, TextSearch } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  lazy,
  memo,
  type KeyboardEvent as ReactKeyboardEvent,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { BundledLanguage } from "shiki";
import { CodeBlockContainer } from "@/components/ai-elements/code-block";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getApiErrorMessage } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { ActionError } from "./action-error";
import { isBufferDirty } from "./file-buffers";
import {
  EMPTY_FILE_EDITOR_SNAPSHOT,
  type FileEditorSnapshot,
  isImageFile,
} from "./file-editor-session";
import { CloseFileDialog, useImagePreview } from "./file-preview";
import { FileRecovery } from "./file-recovery";
import { AppShellPlaceholder, PanelResizeHandle } from "./ide-helpers";
import { fileEditorSessions, useIdeStore } from "./ide-store";
import { ProjectFileTree } from "./project-file-tree-view";
import { ProjectSearchView } from "./project-search-view";
import { RightPanelExpandButton } from "./right-panel-expand-button";
import { RightPanelHeaderIconButton } from "./right-panel-header-icon-button";
import { useShortcutMatcher } from "./shortcuts/shortcuts";
import { type StandardTabItem, StandardTabs } from "./standard-tabs";
import type { ProjectFilePosition } from "./store/ide-store-types";
import { useProjectEditorDestinations } from "./use-open-project-folder";
import { WordWrapToggle } from "./word-wrap-toggle";

const FILE_TREE_MIN_WIDTH_PX = 250;
const FILE_TREE_MAX_WIDTH_RATIO = 0.5;

const FileCodeEditor = lazy(() => import("./file-code-editor"));

export interface FileExplorerPanelProps {
  active?: boolean;
  expanded?: boolean;
  onClosePanel: () => void;
  onToggleExpanded?: () => void;
  projectId?: string | null;
}

/** What the tree column shows: the file tree, or find in files. */
type FileTreeMode = "files" | "search";

const inferLanguage = (filePath: string): BundledLanguage => {
  const extension = filePath.split(".").pop()?.toLowerCase() ?? "";
  const languages: Record<string, BundledLanguage> = {
    c: "c",
    cpp: "cpp",
    css: "css",
    go: "go",
    html: "html",
    java: "java",
    js: "javascript",
    json: "json",
    jsx: "jsx",
    md: "markdown",
    mjs: "javascript",
    py: "python",
    rs: "rust",
    sh: "bash",
    sql: "sql",
    ts: "typescript",
    tsx: "tsx",
    txt: "log",
    yml: "yaml",
    yaml: "yaml",
  };

  return languages[extension] ?? "log";
};

const noSubscription = () => () => {};
const emptySnapshot = (): FileEditorSnapshot => EMPTY_FILE_EDITOR_SNAPSHOT;

/** The project's file editor session and its current snapshot. */
const useFileEditorSession = (projectId: string | null) => {
  const session = projectId ? fileEditorSessions.session(projectId) : null;
  const snapshot = useSyncExternalStore(
    session?.subscribe ?? noSubscription,
    session?.getSnapshot ?? emptySnapshot,
  );
  return { session, snapshot };
};

function useEditorTabs(
  session: ReturnType<typeof useFileEditorSession>["session"],
  resetEditorChrome: () => void,
) {
  const handleSelectFile = useCallback(
    (path: string | null) => {
      if (!session || !path) {
        return;
      }

      session.open(path);
      resetEditorChrome();
    },
    [resetEditorChrome, session],
  );

  const handlePinFile = useCallback(
    (path: string) => {
      if (!session) {
        return;
      }

      session.open(path, { pin: true });
      resetEditorChrome();
    },
    [resetEditorChrome, session],
  );

  const handleOpenSearchResult = useCallback(
    (
      path: string,
      position: ProjectFilePosition,
      { pin }: { pin: boolean },
    ) => {
      if (!session) {
        return;
      }

      session.open(path, { focus: pin, pin, position });
      resetEditorChrome();
    },
    [resetEditorChrome, session],
  );

  const handleActivateTab = useCallback(
    (path: string) => {
      if (!session) {
        return;
      }

      session.activate(path);
      resetEditorChrome();
    },
    [resetEditorChrome, session],
  );

  // Closing a tab with unsaved changes asks Save / Discard / Cancel first,
  // so a draft never outlives its tab.
  const [pendingCloseTab, setPendingCloseTab] = useState<string | null>(null);

  const handleCloseTab = useCallback(
    (path: string) => {
      if (!session) {
        return;
      }

      if (session.close(path) === "confirm") {
        setPendingCloseTab(path);
        return;
      }
      resetEditorChrome();
    },
    [resetEditorChrome, session],
  );

  const handleReorderTabs = useCallback(
    (fromIndex: number, toIndex: number) => {
      session?.reorder(fromIndex, toIndex);
    },
    [session],
  );

  const handleSelectedFileMissing = useCallback(
    (path: string) => {
      session?.forgetMissing(path);
    },
    [session],
  );

  const handleSaveAndClosePendingTab = useCallback(async () => {
    const pending = pendingCloseTab;
    setPendingCloseTab(null);
    if (session && pending && (await session.saveAndClose(pending))) {
      resetEditorChrome();
    }
  }, [pendingCloseTab, resetEditorChrome, session]);

  const handleDiscardAndClosePendingTab = useCallback(() => {
    const pending = pendingCloseTab;
    setPendingCloseTab(null);
    if (session && pending) {
      session.discardAndClose(pending);
      resetEditorChrome();
    }
  }, [pendingCloseTab, resetEditorChrome, session]);

  return {
    handleSelectFile,
    handlePinFile,
    handleOpenSearchResult,
    handleActivateTab,
    handleCloseTab,
    handleReorderTabs,
    handleSelectedFileMissing,
    pendingCloseTab,
    setPendingCloseTab,
    handleSaveAndClosePendingTab,
    handleDiscardAndClosePendingTab,
  };
}

function useTreeResize() {
  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const treePaneRef = useRef<HTMLDivElement | null>(null);
  const treeWidthRef = useRef<number | null>(null);
  const handleTreeResizeStart = useCallback(() => {
    treeWidthRef.current =
      treePaneRef.current?.getBoundingClientRect().width ??
      FILE_TREE_MIN_WIDTH_PX;
  }, []);

  const handleTreeResize = useCallback((deltaX: number) => {
    const containerWidth =
      splitContainerRef.current?.getBoundingClientRect().width ?? 0;
    const maxWidth = Math.max(
      FILE_TREE_MIN_WIDTH_PX,
      containerWidth * FILE_TREE_MAX_WIDTH_RATIO,
    );
    const nextWidth = Math.min(
      maxWidth,
      Math.max(
        FILE_TREE_MIN_WIDTH_PX,
        (treeWidthRef.current ?? FILE_TREE_MIN_WIDTH_PX) + deltaX,
      ),
    );

    treeWidthRef.current = nextWidth;
    if (treePaneRef.current) {
      treePaneRef.current.style.width = `${nextWidth}px`;
    }
  }, []);

  return {
    splitContainerRef,
    treePaneRef,
    treeWidthRef,
    handleTreeResizeStart,
    handleTreeResize,
  };
}

function useSelectedFile(
  snapshot: FileEditorSnapshot,
  hostId: string,
  projectPath: string | null,
) {
  const panelsT = useTranslations("panels");
  const uiT = useTranslations("ui");
  // The session keeps errors as thrown; this puts them into words.
  const describeError = useCallback(
    (error: unknown, fallback: string) =>
      typeof error === "string"
        ? error
        : getApiErrorMessage(error, fallback, (status) =>
            uiT("requestFailedStatus", { status }),
          ),
    [uiT],
  );

  const selectedFilePath = snapshot.activePath;
  const selectedFileIsImage = selectedFilePath
    ? isImageFile(selectedFilePath)
    : false;
  const selectedFileBuffer = selectedFilePath
    ? (snapshot.buffers[selectedFilePath] ?? null)
    : null;
  const selectedFileRead = selectedFilePath
    ? (snapshot.reads[selectedFilePath] ?? null)
    : null;
  const selectedFileMetadata = selectedFileRead?.metadata ?? null;
  const selectedFileIsDirty = isBufferDirty(selectedFileBuffer);
  // Too large or binary: a notice in place of the preview, not an error.
  const selectedFilePreviewMessage =
    selectedFileRead?.status === "unavailable"
      ? describeError(selectedFileRead.error, panelsT("failedToReadFile"))
      : null;
  const { imageError, imageLoading, selectedImagePreviewUrl } = useImagePreview(
    {
      describeError,
      hostId,
      projectPath,
      selectedFileIsImage,
      selectedFilePath,
    },
  );
  const fileError = selectedFileIsImage
    ? imageError
    : selectedFileRead?.status === "failed"
      ? describeError(selectedFileRead.error, panelsT("failedToReadFile"))
      : null;
  const fileLoading = selectedFileIsImage
    ? imageLoading
    : selectedFileRead?.status === "loading";
  const selectedFileReveal =
    snapshot.reveal && snapshot.reveal.path === selectedFilePath
      ? snapshot.reveal
      : null;

  return {
    selectedFilePath,
    selectedFileBuffer,
    selectedFileIsDirty,
    selectedFileMetadata,
    selectedFileIsImage,
    selectedImagePreviewUrl,
    selectedFileReveal,
    selectedFilePreviewMessage,
    describeError,
    fileError,
    fileLoading,
  };
}

type EditorPaneProps = ReturnType<typeof useFileEditorSession> & {
  tabs: ReturnType<typeof useEditorTabs>;
  editorSearchRequest: number;
  setIsEditorSearchOpen: (value: boolean) => void;
  isEditorSearchOpen: boolean;
  onSearch: () => void;
  wordWrapEnabled: boolean;
  hostId: string;
  projectPath: string;
};

const EditorPane = ({
  snapshot,
  session,
  tabs,
  editorSearchRequest,
  setIsEditorSearchOpen,
  isEditorSearchOpen,
  onSearch,
  wordWrapEnabled,
  hostId,
  projectPath,
}: EditorPaneProps) => {
  const commonT = useTranslations("common");
  const panelsT = useTranslations("panels");
  const uiT = useTranslations("ui");

  const {
    handleActivateTab,
    handleCloseTab,
    handlePinFile,
    handleReorderTabs,
  } = tabs;
  const selected = useSelectedFile(snapshot, hostId, projectPath);
  const {
    selectedFilePath,
    selectedFileBuffer,
    selectedFileIsImage,
    selectedFileIsDirty,
    selectedFileMetadata,
  } = selected;
  const fileTabItems = useMemo<StandardTabItem[]>(
    () =>
      snapshot.tabs.map((tab) => ({
        id: tab.path,
        label: tab.path.split("/").pop() ?? tab.path,
        labelClassName: tab.pinned ? undefined : "italic",
        leading: isBufferDirty(snapshot.buffers[tab.path]) ? (
          <span
            className="size-2 shrink-0 rounded-full bg-amber-500"
            title={panelsT("unsavedChanges")}
          />
        ) : (
          <FileIcon className="shrink-0 text-muted-foreground" size={12} />
        ),
      })),
    [panelsT, snapshot.buffers, snapshot.tabs],
  );

  const handleSaveEditing = useCallback(async () => {
    if (session && selectedFilePath) {
      await session.save(selectedFilePath);
    }
  }, [selectedFilePath, session]);

  const isSaveShortcut = useShortcutMatcher("saveFile");
  const handleEditorKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (isSaveShortcut(event.nativeEvent)) {
        event.preventDefault();
        void handleSaveEditing();
      }
    },
    [handleSaveEditing, isSaveShortcut],
  );

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
      {fileTabItems.length > 0 ? (
        <div className="flex shrink-0 items-center border-b border-surface-200 dark:border-surface-800 bg-surface-50 dark:bg-surface-900 px-2 py-1">
          <StandardTabs
            activeId={selectedFilePath}
            ariaLabel={panelsT("openFiles")}
            canClose={true}
            className="flex-1"
            items={fileTabItems}
            onActivate={handleActivateTab}
            onClose={handleCloseTab}
            onDoubleClick={(item) => handlePinFile(item.id)}
            onReorder={handleReorderTabs}
          />
          {selectedFilePath && selectedFileBuffer && !selectedFileIsImage ? (
            <div className="ml-2 flex shrink-0 items-center gap-1">
              <Button
                aria-label={uiT("searchCurrentFile")}
                aria-pressed={isEditorSearchOpen}
                className={
                  isEditorSearchOpen
                    ? "bg-muted text-foreground"
                    : "text-muted-foreground"
                }
                onClick={onSearch}
                size="icon-xs"
                title={uiT("searchCurrentFile")}
                type="button"
                variant="ghost"
              >
                <Search className="size-3.5" />
              </Button>
              <Button
                aria-label={commonT("save")}
                className={
                  selectedFileIsDirty ? undefined : "text-muted-foreground"
                }
                disabled={
                  selectedFileBuffer.status !== "dirty" ||
                  !selectedFileMetadata?.writable
                }
                onClick={() => void handleSaveEditing()}
                size="icon-xs"
                title={commonT("save")}
                type="button"
                variant={selectedFileIsDirty ? "accent-subtle" : "ghost"}
              >
                {selectedFileBuffer.status === "saving" ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <Save className="size-3.5" />
                )}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden">
        <FileContent
          selected={selected}
          session={session}
          handleEditorKeyDown={handleEditorKeyDown}
          wordWrapEnabled={wordWrapEnabled}
          editorSearchRequest={editorSearchRequest}
          setIsEditorSearchOpen={setIsEditorSearchOpen}
        />
      </div>
    </div>
  );
};

const FileContent = ({
  selected,
  session,
  handleEditorKeyDown,
  editorSearchRequest,
  setIsEditorSearchOpen,
  wordWrapEnabled,
}: Pick<
  EditorPaneProps,
  | "session"
  | "wordWrapEnabled"
  | "editorSearchRequest"
  | "setIsEditorSearchOpen"
> & {
  selected: ReturnType<typeof useSelectedFile>;
  handleEditorKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
}) => {
  const panelsT = useTranslations("panels");

  const {
    selectedFilePath,
    selectedFileBuffer,
    selectedFileMetadata,
    selectedFileIsImage,
    selectedImagePreviewUrl,
    selectedFileReveal,
    selectedFilePreviewMessage,
    describeError,
    fileError,
    fileLoading,
  } = selected;
  if (!selectedFilePath || selectedFilePreviewMessage)
    return (
      <div className="h-full p-3">
        <AppShellPlaceholder
          message={
            selectedFilePath && selectedFilePreviewMessage
              ? selectedFilePreviewMessage
              : panelsT("noFileSelected")
          }
        />
      </div>
    );
  if (fileError)
    return (
      <div className="p-3">
        <ActionError error={fileError} announce />
      </div>
    );
  if (
    fileLoading &&
    (selectedFileIsImage ? !selectedImagePreviewUrl : !selectedFileBuffer)
  )
    return (
      <div className="flex h-full items-center justify-center gap-2 text-muted-foreground text-sm">
        <Spinner className="size-4" />
      </div>
    );
  if (selectedFileIsImage)
    return selectedImagePreviewUrl ? (
      <div className="flex h-full items-center justify-center p-6">
        <img
          alt={selectedFilePath}
          className="max-h-full max-w-full object-contain"
          src={selectedImagePreviewUrl}
        />
      </div>
    ) : null;
  if (!selectedFileBuffer) return null;
  return (
    <CodeBlockContainer
      className="flex h-full max-h-full flex-col overflow-hidden rounded-none border-0 shadow-none"
      language={inferLanguage(selectedFilePath)}
      onKeyDownCapture={handleEditorKeyDown}
      style={{ contentVisibility: "visible" }}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        {selectedFileMetadata?.readOnlyReason ? (
          <div className="shrink-0 border-amber-500/30 border-b bg-amber-500/10 px-3 py-2 text-amber-800 text-xs dark:text-amber-200">
            {selectedFileMetadata.readOnlyReason}
          </div>
        ) : null}
        {selectedFileBuffer.error ? (
          <div className="flex shrink-0 items-center justify-between gap-3 border-destructive-border border-b bg-destructive-surface-muted px-3 py-2 text-destructive text-xs">
            <div>
              <div>
                {describeError(
                  selectedFileBuffer.error,
                  panelsT("failedToSaveFile"),
                )}
              </div>
              {selectedFileBuffer.status === "conflict" ? (
                <div className="mt-1 font-medium">
                  {panelsT("reloadDraftWarning")}
                </div>
              ) : null}
            </div>
            {selectedFilePath && session && (
              <FileRecovery
                key={selectedFilePath}
                session={session}
                path={selectedFilePath}
                buffer={selectedFileBuffer}
              />
            )}
          </div>
        ) : null}
        <div className="min-h-0 flex-1">
          <Suspense
            fallback={
              <div className="flex h-full items-center justify-center">
                <Spinner className="size-4 text-muted-foreground" />
              </div>
            }
          >
            <FileCodeEditor
              disabled={
                selectedFileBuffer.status === "saving" ||
                !selectedFileMetadata?.writable
              }
              filePath={selectedFilePath}
              key={selectedFilePath}
              lineEnding={
                selectedFileMetadata?.lineEnding ??
                (selectedFileBuffer.diskContent.includes("\r\n")
                  ? "crlf"
                  : "lf")
              }
              onChange={(content) => session?.edit(selectedFilePath, content)}
              onSearchOpenChange={setIsEditorSearchOpen}
              reveal={selectedFileReveal}
              searchRequest={editorSearchRequest}
              value={selectedFileBuffer.draftContent}
              wordWrap={wordWrapEnabled}
            />
          </Suspense>
        </div>
      </div>
    </CodeBlockContainer>
  );
};

const FileExplorerPanelImpl = ({
  active = true,
  expanded = false,
  onClosePanel,
  onToggleExpanded,
  projectId: requestedProjectId,
}: FileExplorerPanelProps) => {
  const commonT = useTranslations("common");
  const fileSearchT = useTranslations("fileSearch");
  const panelsT = useTranslations("panels");
  const activeProject = useIdeStore((s) =>
    requestedProjectId
      ? (s.projects.find((project) => project.id === requestedProjectId) ??
        null)
      : s.getActiveProject(),
  );

  const {
    splitContainerRef,
    treePaneRef,
    treeWidthRef,
    handleTreeResizeStart,
    handleTreeResize,
  } = useTreeResize();
  const projectId = activeProject?.id ?? null;
  const hostId = getProjectHostId(activeProject);
  const { session, snapshot } = useFileEditorSession(projectId);
  const [editorSearchRequest, setEditorSearchRequest] = useState(0);
  const [isEditorSearchOpen, setIsEditorSearchOpen] = useState(false);
  const [treeMode, setTreeMode] = useState<FileTreeMode>("files");
  const [treeToolbarSlot, setTreeToolbarSlot] = useState<HTMLDivElement | null>(
    null,
  );
  const [projectSearchFocusRequest, setProjectSearchFocusRequest] = useState(0);
  const wordWrapEnabled = activeProject?.ui.fileEditorWordWrap ?? true;
  const projectFilesRefreshKey = useIdeStore((s) =>
    projectId ? (s.projectFilesRefreshKeys[projectId] ?? 0) : 0,
  );
  const fileSearchRequest = useIdeStore((s) =>
    projectId ? (s.projectFileSearchRequests[projectId] ?? 0) : 0,
  );

  const isMacOs = useIdeStore((s) => s.isMacOs);
  const destinations = useProjectEditorDestinations(isMacOs)(activeProject);
  const fileManager = destinations.find(({ editor }) => editor.isFileExplorer);

  const handleWordWrapChange = useCallback(
    (enabled: boolean) => {
      if (!projectId) {
        return;
      }

      useIdeStore.getState().updateProject(projectId, (project) => ({
        ...project,
        ui: {
          ...project.ui,
          fileEditorWordWrap: enabled,
        },
      }));
    },
    [projectId],
  );

  const handledFileSearchRequestRef = useRef(0);
  useEffect(() => {
    if (!active || fileSearchRequest === handledFileSearchRequestRef.current) {
      return;
    }
    handledFileSearchRequestRef.current = fileSearchRequest;
    setTreeMode("search");
    setProjectSearchFocusRequest((current) => current + 1);
  }, [active, fileSearchRequest]);

  const handleTreeModeChange = useCallback((mode: FileTreeMode) => {
    setTreeMode(mode);
    if (mode === "search") {
      setProjectSearchFocusRequest((current) => current + 1);
    }
  }, []);

  const resetEditorChrome = useCallback(() => {
    setEditorSearchRequest(0);
    setIsEditorSearchOpen(false);
  }, []);

  const tabs = useEditorTabs(session, resetEditorChrome);
  const {
    handleSelectFile,
    handlePinFile,
    handleOpenSearchResult,
    handleSelectedFileMissing,
    pendingCloseTab,
    setPendingCloseTab,
    handleSaveAndClosePendingTab,
    handleDiscardAndClosePendingTab,
  } = tabs;
  const treeModeToggle = (
    <Tabs
      onValueChange={(value) => {
        if (value === "files" || value === "search") {
          handleTreeModeChange(value);
        }
      }}
      value={treeMode}
    >
      <TabsList aria-label={fileSearchT("view")}>
        <TabsTrigger
          aria-label={commonT("files")}
          className="w-7 px-0"
          title={commonT("files")}
          value="files"
        >
          <Files className="size-3.5" />
        </TabsTrigger>
        <TabsTrigger
          aria-label={fileSearchT("title")}
          className="w-7 px-0"
          title={fileSearchT("title")}
          value="search"
        >
          <TextSearch className="size-3.5" />
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );

  if (!activeProject) {
    return (
      <div className="flex h-full flex-col overflow-hidden">
        <div className="flex min-h-[50px] items-center gap-2 border-b border-surface-200 dark:border-surface-800 bg-surface-50 dark:bg-surface-900 px-3 py-2 text-sm font-medium">
          <RightPanelHeaderIconButton icon={Files} onClose={onClosePanel} />
          <span>{commonT("files")}</span>
          <div className="flex-1" />
          {onToggleExpanded ? (
            <RightPanelExpandButton
              expanded={Boolean(expanded)}
              onToggle={onToggleExpanded}
            />
          ) : null}
        </div>
        <div
          className="min-h-0 flex-1 overflow-hidden p-3"
          data-right-panel-body
        >
          <AppShellPlaceholder message={panelsT("addProjectForFiles")} />
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="grid min-h-[50px] grid-cols-[auto_1fr_auto] items-center gap-2 border-b border-surface-200 dark:border-surface-800 bg-surface-50 dark:bg-surface-900 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <RightPanelHeaderIconButton icon={Files} onClose={onClosePanel} />
          <div className="truncate text-sm font-medium">{commonT("files")}</div>
        </div>
        {fileManager ? (
          <button
            className="min-w-0 max-w-full justify-self-center truncate rounded px-2 py-1 text-center text-muted-foreground text-xs transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500"
            onClick={() => void fileManager.open()}
            title={commonT("open")}
            type="button"
          >
            {activeProject.path}
          </button>
        ) : (
          <div
            className="min-w-0 max-w-full justify-self-center truncate px-2 py-1 text-center text-muted-foreground text-xs"
            title={activeProject.path}
          >
            {activeProject.path}
          </div>
        )}
        <div className="flex shrink-0 items-center gap-1">
          <WordWrapToggle
            onPressedChange={handleWordWrapChange}
            pressed={wordWrapEnabled}
          />
          {onToggleExpanded ? (
            <RightPanelExpandButton
              expanded={Boolean(expanded)}
              onToggle={onToggleExpanded}
            />
          ) : null}
        </div>
      </div>

      <div
        className="flex min-h-0 flex-1 overflow-hidden"
        data-right-panel-body
        ref={splitContainerRef}
      >
        {/* File tree */}
        <div
          ref={treePaneRef}
          className="shrink-0 overflow-hidden"
          style={{
            width: `${treeWidthRef.current ?? FILE_TREE_MIN_WIDTH_PX}px`,
            minWidth: FILE_TREE_MIN_WIDTH_PX,
            maxWidth: `${FILE_TREE_MAX_WIDTH_RATIO * 100}%`,
          }}
        >
          <div className="flex h-full flex-col border-r border-surface-200 dark:border-surface-800 bg-background">
            {/* One switch for both modes, so its selection slides between
                them; the visible mode renders its input beside it. */}
            <div className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-2">
              {treeModeToggle}
              <div className="min-w-0 flex-1" ref={setTreeToolbarSlot} />
            </div>
            {/* Both stay mounted so switching keeps the tree's expansion
                and the search's results. */}
            <div
              className={cn("min-h-0 flex-1", treeMode !== "files" && "hidden")}
            >
              <ProjectFileTree
                active={active}
                hostId={hostId}
                onPinFile={handlePinFile}
                onSelectedFileMissing={handleSelectedFileMissing}
                onSelectFile={handleSelectFile}
                projectPath={activeProject.path}
                refreshVersion={projectFilesRefreshKey}
                selectedFilePath={snapshot.activePath}
                toolbarSlot={treeMode === "files" ? treeToolbarSlot : null}
              />
            </div>
            <div
              className={cn(
                "min-h-0 flex-1",
                treeMode !== "search" && "hidden",
              )}
            >
              <ProjectSearchView
                active={active && treeMode === "search"}
                focusRequest={projectSearchFocusRequest}
                hostId={hostId}
                toolbarSlot={treeMode === "search" ? treeToolbarSlot : null}
                onOpenResult={handleOpenSearchResult}
                projectPath={activeProject.path}
                refreshVersion={projectFilesRefreshKey}
              />
            </div>
          </div>
        </div>

        <PanelResizeHandle
          side="right"
          onResize={handleTreeResize}
          onResizeStart={handleTreeResizeStart}
        />

        <EditorPane
          session={session}
          snapshot={snapshot}
          tabs={tabs}
          editorSearchRequest={editorSearchRequest}
          setIsEditorSearchOpen={setIsEditorSearchOpen}
          isEditorSearchOpen={isEditorSearchOpen}
          onSearch={() => setEditorSearchRequest((current) => current + 1)}
          wordWrapEnabled={wordWrapEnabled}
          hostId={hostId}
          projectPath={activeProject.path}
        />
      </div>
      <CloseFileDialog
        pendingCloseTab={pendingCloseTab}
        setPendingCloseTab={setPendingCloseTab}
        handleDiscardAndClosePendingTab={handleDiscardAndClosePendingTab}
        handleSaveAndClosePendingTab={handleSaveAndClosePendingTab}
      />
    </div>
  );
};

export const FileExplorerPanel = memo(FileExplorerPanelImpl);
FileExplorerPanel.displayName = "FileExplorerPanel";
