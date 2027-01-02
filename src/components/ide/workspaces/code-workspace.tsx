import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { BrowserTabState, GitPanelTab, ProjectConfig } from "@/types/ide";
import { areProjectsEqualExceptLastUsedAt } from "../ide-state";
import { useIdeStore } from "../ide-store";
import type { RightPanelView } from "../ide-types";
import {
  isStandaloneChatProject,
  rightPanelViewFor,
  viewOf,
} from "../project-kind";
import { projectResourceKey, useProjectResource } from "../project-resources";
import { RightPanelViews } from "../right-panel-views";
import { useShortcut } from "../shortcuts/shortcuts";
import {
  EMPTY_TERMINAL_SESSION_IDS,
  WORKSPACE_SIDE_NAV_WIDTH_PX,
} from "../workspace";
import { WorkspaceRightPanel } from "../workspace/right-panel";
import { WorkspaceRightRail } from "../workspace/right-rail";
import { useWorkspaceChat } from "../workspace/use-workspace-chat";
import { useWorkspaceWidth } from "../workspace/use-workspace-width";
import { WorkspaceChats } from "../workspace/workspace-chats";

export interface CodeWorkspaceProps {
  active: boolean;
  project: ProjectConfig;
}

const EMPTY_BROWSER_TABS: BrowserTabState[] = [];

/**
 * Whether a standalone chat's folder holds a file yet. Read while the chat
 * is shown, and again whenever its files change (the host reconnecting and
 * the window coming back count). A failed read keeps the last answer, so an
 * unreachable Host does not hide the files it had. Always false for others.
 */
const useChatFolderHasFiles = (project: ProjectConfig, read: boolean) => {
  const resource = useProjectResource(
    read
      ? projectResourceKey("projectFiles", project.path, {
          params: { maxResults: 1 },
        })
      : null,
    { active: read },
  );
  const lastKnownRef = useRef(false);
  if (resource.error === undefined && resource.data) {
    lastKnownRef.current = resource.data.count > 0;
  }
  return read && lastKnownRef.current;
};

/**
 * A Project's workspace: its chat between the side nav and the right rail.
 * A standalone chat renders the Chats view's middle instead: no side nav
 * (the shell's Chats sidebar stands in for it) and no Git, and the right
 * rail only once there is something to show in it.
 */
const CodeWorkspaceComponent = ({ active, project }: CodeWorkspaceProps) => {
  const projectId = project.id;
  const standaloneChat = isStandaloneChatProject(project);
  const view = viewOf(project);

  // ── Store selectors ─────────────────────────────────────────────────
  const [rightPanelExpandedRequested, setRightPanelExpandedRequested] =
    useState(false);
  const horizontalPanelsRef = useRef<HTMLDivElement>(null);
  const workspaceWidth = useWorkspaceWidth(active, horizontalPanelsRef);
  const showChat = useCallback(() => setRightPanelExpandedRequested(false), []);
  const { newChat, ui: projectUi } = useWorkspaceChat(
    project,
    active,
    horizontalPanelsRef,
    showChat,
  );
  const projectPanelSizes = projectUi.panelSizes;
  const rightVisible = projectUi.rightPanelOpen;
  const projectTerminalSessionIds = useIdeStore(
    (s) => s.projectTerminalSessionIds[projectId] ?? EMPTY_TERMINAL_SESSION_IDS,
  );
  const browserTabs = useIdeStore(
    (s) => s.browserTabsByProject[projectId] ?? EMPTY_BROWSER_TABS,
  );
  const activeBrowserTabId = useIdeStore(
    (s) => s.activeBrowserTabIdByProject[projectId] ?? null,
  );
  const setProjectPanelSizes = useIdeStore((s) => s.setProjectPanelSizes);
  // A saved view the Project cannot show is shown as showRightPanelView
  // shows a new request for it.
  const rightPanelView = rightPanelViewFor(project, projectUi.rightPanelView);
  const showRightPanelView = useIdeStore((s) => s.showRightPanelView);
  const closeRightPanel = useIdeStore((s) => s.closeRightPanel);
  const toggleRightPanel = useIdeStore((s) => s.toggleRightPanel);
  const openProjectTerminal = useIdeStore((s) => s.openProjectTerminal);

  const chatFolderHasFiles = useChatFolderHasFiles(
    project,
    standaloneChat && active,
  );

  // ── Derived values ──────────────────────────────────────────────────
  const hasProjectTerminalSessions = projectTerminalSessionIds.length > 0;
  const terminalPanelVisible =
    rightVisible && rightPanelView === "terminal" && hasProjectTerminalSessions;
  const terminalHiddenWithActiveSession =
    hasProjectTerminalSessions && !terminalPanelVisible;
  const stashAvailable = (projectUi.stashItems?.length ?? 0) > 0;
  const activeBrowserTab =
    browserTabs.find((tab) => tab.id === activeBrowserTabId) ??
    browserTabs[0] ??
    null;
  const browserPanelVisible = rightVisible && rightPanelView === "browser";
  // Every right-panel view can expand over the chats.
  const panelExpanded = rightPanelExpandedRequested && rightVisible;
  const browserHiddenWithActiveTab =
    Boolean(activeBrowserTab?.url) && !browserPanelVisible;
  // A chat's Files, terminal and browser stay out of the way until it has
  // made a file or opened one of them.
  const rightRailHasContent =
    !standaloneChat ||
    chatFolderHasFiles ||
    hasProjectTerminalSessions ||
    browserTabs.some((tab) => Boolean(tab.url)) ||
    stashAvailable;
  const showRightRail = rightVisible || rightRailHasContent;
  // Files open in a chat only once its folder has one.
  const filesAvailable = !standaloneChat || chatFolderHasFiles;
  const leftChromeWidth = view.sidebar ? 0 : WORKSPACE_SIDE_NAV_WIDTH_PX;
  const rightRailWidth = showRightRail ? WORKSPACE_SIDE_NAV_WIDTH_PX : 0;

  const handleRightResizeEnd = useCallback(
    (width: number) => {
      if (!active) {
        return;
      }

      setProjectPanelSizes(projectId, (current) => ({
        ...current,
        rightPanelWidth: width,
      }));
    },
    [active, projectId, setProjectPanelSizes],
  );

  // What the right panel shows is the store's (showRightPanelView): the
  // rail, the shortcuts and the Git tabs toggle a view that is already
  // showing closed. Whether it is expanded is this workspace's.
  const handleToggleRightPanel = useCallback(() => {
    // Nothing to open in a chat that has made nothing yet.
    if (!rightVisible && !rightRailHasContent) return;
    toggleRightPanel(projectId);
  }, [projectId, rightRailHasContent, rightVisible, toggleRightPanel]);

  const handleCloseRightPanel = useCallback(() => {
    setRightPanelExpandedRequested(false);
    closeRightPanel(projectId);
  }, [closeRightPanel, projectId]);

  const handleSelectRightPanelView = useCallback(
    (view: RightPanelView) => {
      showRightPanelView(projectId, view, { toggle: true });
    },
    [projectId, showRightPanelView],
  );

  const handleOpenTerminal = useCallback(
    () => handleSelectRightPanelView("terminal"),
    [handleSelectRightPanelView],
  );

  const handleShowBrowser = useCallback(
    () => handleSelectRightPanelView("browser"),
    [handleSelectRightPanelView],
  );

  // Changes and the pull request are tabs of the Git panel: show the tab
  // there, or close the panel when it is what the panel already shows.
  const handleShowGitPanelTab = useCallback(
    (gitTab: GitPanelTab) => {
      showRightPanelView(projectId, "git", { gitTab, toggle: true });
    },
    [projectId, showRightPanelView],
  );

  const handleShowChanges = useCallback(
    () => handleShowGitPanelTab("changes"),
    [handleShowGitPanelTab],
  );

  const handleShowPullRequest = useCallback(
    () => handleShowGitPanelTab("pull-request"),
    [handleShowGitPanelTab],
  );

  // The Git panel on the tab it last showed, or closed when it is shown.
  const handleShowGit = useCallback(
    () => handleSelectRightPanelView("git"),
    [handleSelectRightPanelView],
  );

  // ── Keyboard shortcuts ───────────────────────────────────────────────
  // Every project's workspace stays mounted; only the visible one answers.
  useShortcut("toggleSidePanel", handleToggleRightPanel, active);
  useShortcut("toggleTerminal", handleOpenTerminal, active);
  useShortcut(
    "showFiles",
    () => handleSelectRightPanelView("explorer"),
    active && filesAvailable,
  );
  useShortcut("showChanges", handleShowChanges, active && view.git);
  useShortcut("showBrowser", handleShowBrowser, active);
  useShortcut("showGit", handleShowGit, active && view.git);
  useShortcut("showPullRequests", handleShowPullRequest, active && view.git);
  useShortcut("showStash", () => handleSelectRightPanelView("stash"), active);
  useShortcut(
    "findInFiles",
    () => useIdeStore.getState().openProjectFileSearch(projectId),
    active && filesAvailable,
  );

  useEffect(() => {
    if (!rightVisible && rightPanelExpandedRequested) {
      setRightPanelExpandedRequested(false);
    }
  }, [rightPanelExpandedRequested, rightVisible]);

  useEffect(() => {
    if (!active || !panelExpanded) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setRightPanelExpandedRequested(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [active, panelExpanded]);

  useEffect(() => {
    if (
      !active ||
      !rightVisible ||
      rightPanelView !== "terminal" ||
      hasProjectTerminalSessions
    ) {
      return;
    }

    void openProjectTerminal(projectId);
  }, [
    active,
    hasProjectTerminalSessions,
    openProjectTerminal,
    projectId,
    rightPanelView,
    rightVisible,
  ]);

  return (
    <div
      className="relative flex h-full overflow-hidden"
      ref={horizontalPanelsRef}
    >
      <WorkspaceChats
        active={active}
        project={project}
        ui={projectUi}
        newChat={newChat}
        showChat={showChat}
      />

      {/* ─── RIGHT: Browser / Explorer ─── */}
      <WorkspaceRightPanel
        chatCount={projectUi.openChatIds.length}
        leftChromeWidth={leftChromeWidth}
        onResizeEnd={handleRightResizeEnd}
        open={rightVisible}
        panelExpanded={panelExpanded}
        rightRailWidth={rightRailWidth}
        width={projectPanelSizes.rightPanelWidth}
        workspaceWidth={workspaceWidth}
      >
        <RightPanelViews
          active={active}
          onClosePanel={handleCloseRightPanel}
          onTogglePanelExpanded={() =>
            setRightPanelExpandedRequested(!panelExpanded)
          }
          open={rightVisible}
          panelExpanded={panelExpanded}
          project={project}
          rightPanelView={rightPanelView}
        />
      </WorkspaceRightPanel>

      {showRightRail ? (
        <WorkspaceRightRail
          active={active}
          browserHiddenWithActiveTab={browserHiddenWithActiveTab}
          onOpenTerminal={handleOpenTerminal}
          onSelectRightPanelView={handleSelectRightPanelView}
          projectPath={project.path}
          rightPanelView={rightPanelView}
          rightVisible={rightVisible}
          showGit={view.git}
          stashAvailable={stashAvailable}
          terminalHiddenWithActiveSession={terminalHiddenWithActiveSession}
        />
      ) : null}
    </div>
  );
};

export const CodeWorkspace = memo(
  CodeWorkspaceComponent,
  (previous, next) =>
    previous.active === next.active &&
    areProjectsEqualExceptLastUsedAt(previous.project, next.project),
);
CodeWorkspace.displayName = "CodeWorkspace";
