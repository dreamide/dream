import {
  FileTree as PierreFileTree,
  useFileTree,
  useFileTreeSearch,
} from "@pierre/trees/react";
import { RotateCw } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { SearchInput } from "@/components/ui/search-input";
import { Spinner } from "@/components/ui/spinner";
import { useProjectGitStatus } from "@/hooks/use-project-git-status";
import { apiClient } from "@/lib/api-client";
import { toFileTreeGitStatus } from "./file-tree-git-status";
import { AppShellPlaceholder } from "./ide-helpers";
import { useMaterialFileTreeIcons } from "./material-file-icon";
import { ProjectFileTree as ProjectFileTreeModule } from "./project-file-tree";
import { projectResourceKey, readProjectResource } from "./project-resources";

const FILE_TREE_ITEM_HEIGHT_PX = 24;
// Flat path index used to back tree search. Paths only, gitignore-aware, and
// fetched at most once per project until the panel is refreshed.
const PROJECT_SEARCH_INDEX_LIMIT = 50_000;
interface ProjectFileTreeProps {
  active: boolean;
  /** The project's Host (`getProjectHostId`). */
  hostId: string;
  onSelectedFileMissing: (path: string) => void;
  projectPath: string;
  refreshVersion: number;
  selectedFilePath: string | null;
  onSelectFile: (path: string | null) => void;
  // Fired on double-click / Enter. Mirrors VS Code: a single click previews
  // the file in a reusable tab, while this promotes it to a persistent tab.
  onPinFile: (path: string) => void;
  /**
   * The panel's toolbar row to render the filter input into, while the tree
   * is the visible mode; null otherwise.
   */
  toolbarSlot: HTMLElement | null;
}

const isMissingPathError = (message: string | null) =>
  Boolean(message && /ENOENT|no such file or directory/i.test(message));

const FILE_TREE_UNSAFE_CSS = `
  :host {
    font-size: 12px;
    line-height: 18px;
  }

  [data-type="item"] {
    border: 0;
    border-radius: 4px;
    box-shadow: none;
    font-family: var(--trees-font-family);
    outline: none;
  }

  [data-type="item"]::before,
  [data-type="item"][data-item-focused="true"]::before,
  [data-type="item"][data-item-selected="true"]::before,
  [data-type="item"]:focus-visible::before {
    content: none;
    display: none;
    border: 0;
    box-shadow: none;
    outline: none;
  }

  [data-file-tree-virtualized-scroll]::-webkit-scrollbar {
    width: 10px;
    height: 10px;
  }

  [data-file-tree-virtualized-scroll]::-webkit-scrollbar-thumb {
    background-color: var(--trees-theme-scrollbar-thumb);
    border: 2px solid transparent;
    border-radius: 999px;
    background-clip: padding-box;
  }
`;

const fileTreeStyle = {
  "--trees-font-family-override":
    'var(--font-jetbrains-mono), ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
  "--trees-focus-ring-offset-override": "0px",
  "--trees-focus-ring-width-override": "0px",
  "--trees-padding-inline-override": "24px",
  "--trees-selected-focused-border-color-override": "transparent",
  "--trees-scrollbar-gutter-override": "10px",
  "--trees-theme-focus-ring": "var(--ring)",
  "--trees-theme-git-added-fg": "var(--git-added)",
  "--trees-theme-git-deleted-fg": "var(--git-deleted)",
  "--trees-theme-git-ignored-fg": "var(--git-ignored)",
  "--trees-theme-git-modified-fg": "var(--git-modified)",
  "--trees-theme-git-renamed-fg": "var(--git-renamed)",
  "--trees-theme-git-untracked-fg": "var(--git-untracked)",
  "--trees-theme-input-bg": "var(--background)",
  "--trees-theme-input-border": "var(--border)",
  "--trees-theme-list-active-selection-bg": "var(--accent)",
  "--trees-theme-list-active-selection-fg": "var(--accent-foreground)",
  "--trees-theme-list-hover-bg": "var(--accent)",
  "--trees-theme-scrollbar-thumb": "var(--border)",
  "--trees-theme-sidebar-bg": "var(--background)",
  "--trees-theme-sidebar-border": "var(--border)",
  "--trees-theme-sidebar-fg": "var(--foreground)",
  "--truncate-marker-background-color": "var(--background)",
  backgroundColor: "var(--background)",
  borderColor: "transparent",
  color: "var(--foreground)",
  colorScheme: "light dark",
  display: "block",
  height: "100%",
  width: "100%",
} as CSSProperties;

export const ProjectFileTree = ({
  active,
  hostId,
  onPinFile,
  onSelectedFileMissing,
  onSelectFile,
  projectPath,
  refreshVersion,
  selectedFilePath,
  toolbarSlot,
}: ProjectFileTreeProps) => {
  const panelsT = useTranslations("panels");
  const materialFileTreeIcons = useMaterialFileTreeIcons();
  // The latest props, for the tree model's listeners, which are bound once.
  const latest = useRef({
    onPinFile,
    onSelectedFileMissing,
    onSelectFile,
    selectedFilePath,
  });
  latest.current = {
    onPinFile,
    onSelectedFileMissing,
    onSelectFile,
    selectedFilePath,
  };
  const treeRef = useRef<ProjectFileTreeModule | null>(null);

  /** Tells the panel when the tree's selection names another file. */
  const followSelection = useCallback((selectedTreePath?: string | null) => {
    const { onSelectFile: select, selectedFilePath: current } = latest.current;
    const next = treeRef.current?.selectedFile(current, selectedTreePath);
    if (next !== undefined && next !== current) {
      select(next);
    }
  }, []);

  const { model } = useFileTree({
    density: "compact",
    fileTreeSearchMode: "hide-non-matches",
    flattenEmptyDirectories: false,
    icons: materialFileTreeIcons,
    initialExpansion: "closed",
    itemHeight: FILE_TREE_ITEM_HEIGHT_PX,
    onSearchChange: (value) => treeRef.current?.searchChanged(value),
    onSelectionChange: (selectedPaths) =>
      followSelection(selectedPaths[0] ?? null),
    paths: [],
    // The built-in search input (`search: true`) is intentionally disabled:
    // it closes the search on blur regardless of `searchBlurBehavior`. We
    // render our own input bound to the model via useFileTreeSearch instead,
    // so the filter persists until the user explicitly clears it.
    search: false,
    stickyFolders: false,
    unsafeCSS: FILE_TREE_UNSAFE_CSS,
  });

  const treeSearch = useFileTreeSearch(model);

  // Loading, expansion, the filter's path injection and reveals
  // (project-file-tree.ts).
  const tree = useMemo(
    () =>
      new ProjectFileTreeModule({
        fetchDirectory: (directory) =>
          apiClient.projectDirectory({ directory, projectPath }, { hostId }),
        // The project's file list from the project resources, shared with
        // the composer's `@` menu (which takes a prefix of it).
        fetchFiles: async () => {
          const payload = await readProjectResource(
            projectResourceKey("projectFiles", projectPath, {
              hostId,
              params: { maxResults: PROJECT_SEARCH_INDEX_LIMIT },
            }),
          );
          return payload.files ?? [];
        },
        model,
      }),
    [hostId, model, projectPath],
  );
  treeRef.current = tree;
  const { directoryErrors, rootStatus } = useSyncExternalStore(
    tree.subscribe,
    tree.getSnapshot,
  );

  useEffect(() => {
    model.setIcons(materialFileTreeIcons);
  }, [materialFileTreeIcons, model]);

  // Changed files are marked in the tree, as in the Changes panel. Untracked
  // files are only in the full status.
  const { status: gitStatus } = useProjectGitStatus(projectPath, {
    active,
    detail: "full",
    hostId,
  });
  useEffect(() => {
    model.setGitStatus(toFileTreeGitStatus(gitStatus?.changes ?? []));
  }, [gitStatus, model]);

  useEffect(() => {
    tree.attach();
    return () => tree.detach();
  }, [tree]);

  useEffect(() => {
    if (active) {
      tree.load(refreshVersion);
    }
  }, [active, refreshVersion, tree]);

  useEffect(() => {
    void refreshVersion;
    tree.deselectOthers(selectedFilePath);
    if (!active || !selectedFilePath) {
      return;
    }

    let cancelled = false;
    void tree.reveal(selectedFilePath).then((outcome) => {
      if (outcome === "missing" && !cancelled) {
        latest.current.onSelectedFileMissing(selectedFilePath);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [active, refreshVersion, selectedFilePath, tree]);

  const wrapperRef = useRef<HTMLDivElement>(null);
  const selectionSyncFrameRef = useRef<number | null>(null);

  const syncSelectionFromModel = useCallback(
    () => followSelection(),
    [followSelection],
  );

  const pinSelectedFile = useCallback(() => {
    const selected = tree.selectedFile(null);
    if (selected) {
      latest.current.onPinFile(selected);
    }
  }, [tree]);

  const scheduleSelectionSync = useCallback(() => {
    if (selectionSyncFrameRef.current !== null) {
      window.cancelAnimationFrame(selectionSyncFrameRef.current);
    }

    selectionSyncFrameRef.current = window.requestAnimationFrame(() => {
      selectionSyncFrameRef.current = null;
      syncSelectionFromModel();
    });
  }, [syncSelectionFromModel]);

  useEffect(
    () => () => {
      if (selectionSyncFrameRef.current !== null) {
        window.cancelAnimationFrame(selectionSyncFrameRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) return;

    const host = wrapper.querySelector("file-tree-container");
    const scrollEl = host?.shadowRoot?.querySelector<HTMLElement>(
      "[data-file-tree-virtualized-scroll]",
    );
    if (!scrollEl) return;

    const SCROLL_MULTIPLIER = 3;

    const handleWheel = (event: WheelEvent) => {
      // Only boost standard pixel-mode wheel events (deltaMode 0)
      if (event.deltaMode !== 0) return;
      event.preventDefault();
      scrollEl.scrollTop += event.deltaY * SCROLL_MULTIPLIER;
      scrollEl.scrollLeft += event.deltaX * SCROLL_MULTIPLIER;
    };

    scrollEl.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      scrollEl.removeEventListener("wheel", handleWheel);
    };
  }, []);

  const nestedErrors = Object.entries(directoryErrors).filter(
    ([directory]) => directory !== ".",
  );

  const toolbar = toolbarSlot
    ? createPortal(
        <SearchInput
          aria-label={panelsT("searchFiles")}
          clearLabel={panelsT("clearSearch")}
          disabled={rootStatus !== "ready"}
          onClear={() => treeSearch.close()}
          onValueChange={(value) => {
            if (treeSearch.isOpen) {
              treeSearch.setValue(value);
            } else {
              treeSearch.open(value);
            }
          }}
          placeholder={panelsT("searchFiles")}
          value={treeSearch.isOpen ? treeSearch.value : ""}
        />,
        toolbarSlot,
      )
    : null;

  if (rootStatus !== "ready") {
    return (
      <div className="flex h-full flex-col">
        {toolbar}
        <div className="min-h-0 flex-1">
          <ProjectFileTreeStatus
            directoryErrors={directoryErrors}
            projectPath={projectPath}
            rootStatus={rootStatus}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={wrapperRef}
      className="flex h-full flex-col"
      onClickCapture={scheduleSelectionSync}
      onDoubleClickCapture={pinSelectedFile}
      onKeyUpCapture={(event) => {
        scheduleSelectionSync();
        if (
          event.key === "Enter" &&
          !(event.target instanceof HTMLInputElement)
        ) {
          pinSelectedFile();
        }
      }}
    >
      {toolbar}
      {nestedErrors.length > 0 ? (
        <div className="shrink-0 space-y-1 p-2 pb-0">
          {nestedErrors.map(([directory, message]) => (
            <div
              className="flex items-center gap-2 rounded-md border border-destructive-border bg-destructive-surface-muted px-2 py-1.5 text-destructive text-xs"
              key={directory}
            >
              <span className="min-w-0 flex-1 truncate" title={message}>
                {directory}: {message}
              </span>
              <button
                aria-label={panelsT("retryDirectory", { directory })}
                className="shrink-0 rounded p-0.5 hover:bg-destructive/10"
                onClick={() => tree.retry(directory)}
                type="button"
              >
                <RotateCw className="size-3" />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <PierreFileTree
          aria-label={panelsT("projectFiles")}
          model={model}
          style={fileTreeStyle}
        />
      </div>
    </div>
  );
};

/** What the tree shows in place of its files while they are not ready. */
const ProjectFileTreeStatus = ({
  directoryErrors,
  projectPath,
  rootStatus,
}: {
  directoryErrors: Record<string, string>;
  projectPath: string;
  rootStatus: "idle" | "loading" | "empty" | "error";
}) => {
  const panelsT = useTranslations("panels");

  if (rootStatus === "idle" || rootStatus === "loading") {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-4 text-muted-foreground" />
      </div>
    );
  }

  if (rootStatus === "error") {
    const rootError =
      directoryErrors["."] ?? panelsT("failedToLoadProjectFiles");
    return (
      <div className="px-3 pb-3">
        {isMissingPathError(rootError) ? (
          <div className="rounded-md border border-surface-200 dark:border-surface-800 bg-background px-3 py-3">
            <div className="font-medium text-foreground text-sm">
              {panelsT("projectFolderNotFound")}
            </div>
            <div className="mt-1 break-all font-mono text-xs text-muted-foreground">
              {projectPath}
            </div>
          </div>
        ) : (
          <div className="rounded-md border border-destructive-border bg-destructive-surface-muted px-3 py-2 text-destructive text-xs">
            {rootError}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="h-full px-3 pb-3">
      <AppShellPlaceholder message={panelsT("noProjectFiles")} />
    </div>
  );
};
