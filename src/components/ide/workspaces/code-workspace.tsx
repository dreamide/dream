import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { BrowserTabState, GitPanelTab, ProjectConfig } from "@/types/ide";
import { useBotOfProject, useBotUnread } from "../bots/bot-store";
import { chatsActivityOf, selectChatActivity } from "../chat-activity";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { areProjectsEqualExceptLastUsedAt } from "../ide-state";
import { useIdeStore } from "../ide-store";
import type { RightPanelView } from "../ide-types";
import {
  isBotProject,
  isOrdinaryProject,
  isStandaloneChatProject,
  rightPanelViewFor,
} from "../project-kind";
import { projectResourceKey, useProjectResource } from "../project-resources";
import { useShortcut } from "../shortcuts/shortcuts";
import { useStartStandaloneChat } from "../standalone-chats";
import {
  BROWSER_PANEL_DEFAULT_WIDTH_PX,
  BROWSER_PANEL_MIN_WIDTH_PX,
  CHAT_HISTORY_PANEL_DEFAULT_WIDTH_PX,
  CHAT_PANEL_MIN_WIDTH_PX,
  clampChatHistoryPanelWidth,
  EMPTY_TERMINAL_SESSION_IDS,
  PANEL_EDGE_PADDING_PX,
  PANEL_RESIZE_HANDLE_SIZE_PX,
  RESERVED_SLIDING_PANEL_TRANSITION,
  WORKSPACE_SIDE_NAV_WIDTH_PX,
} from "../workspace";
import { WorkspaceChatStack } from "../workspace/chat-stack";
import { WorkspaceHistoryPanel } from "../workspace/history-panel";
import { WorkspaceRightPanel } from "../workspace/right-panel";
import { WorkspaceRightRail } from "../workspace/right-rail";
import { WorkspaceSideNav } from "../workspace/side-nav";
import { useMountedProjectChats } from "../workspace/use-mounted-chats";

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
          hostId: getProjectHostId(project),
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
 * rail only once there is something to show in it. A Bot renders the Bots
 * view's middle: its side nav and history for its chats, the Bot's header
 * above its chat, and a right rail with its profile instead of the
 * Project's files, terminal, Git and stash.
 */
const CodeWorkspaceComponent = ({ active, project }: CodeWorkspaceProps) => {
  const projectId = project.id;
  const standalone = project.standalone !== null;
  const standaloneChat = isStandaloneChatProject(project);
  const botProject = isBotProject(project);
  // The shell's Chats sidebar stands in for a chat's side nav and history.
  // A Bot's chats are its Project's, in its side nav's history as any
  // Project's are; the Bots sidebar lists the Bots themselves.
  const ownSidebar = !standaloneChat;
  const bot = useBotOfProject(botProject ? projectId : null);
  const botUnread = useBotUnread(bot?.hostId ?? "", bot?.id ?? "");

  // ── Store selectors ─────────────────────────────────────────────────
  const projectUi = useIdeStore(
    (s) => s.projects.find((item) => item.id === projectId)?.ui ?? project.ui,
  );
  const projectPanelSizes = projectUi.panelSizes;
  const rightVisible = projectUi.rightPanelOpen;
  const activeChatId = projectUi.activeChatId;
  const openChatIds = projectUi.openChatIds;
  const chatColumnWidths = projectUi.chatColumnWidths;
  // Chats side by side are a Code view Project's; the Chats and Bots views
  // show one chat at a time.
  const multiChatAvailable = isOrdinaryProject(project);
  const multiChat = multiChatAvailable && projectUi.multiChat;
  const chats = useIdeStore(
    useShallow((s) => s.chats.filter((chat) => chat.projectId === projectId)),
  );
  const historyHasUnseenChats = useChatTurnOutcomes((s) =>
    chats.some((chat) => chat.deletedAt === null && Boolean(s.unread[chat.id])),
  );
  // A chat off screen, such as a Bot's scheduled run, shows its own spinner
  // only in the history; the history's button says one is going.
  const historyActivity = useIdeStore((s) =>
    chatsActivityOf(
      selectChatActivity(s),
      chats
        .filter(
          (chat) => chat.deletedAt === null && !openChatIds.includes(chat.id),
        )
        .map((chat) => chat.id),
    ),
  );
  const projectTerminalSessionIds = useIdeStore(
    (s) => s.projectTerminalSessionIds[projectId] ?? EMPTY_TERMINAL_SESSION_IDS,
  );
  const browserTabs = useIdeStore(
    (s) => s.browserTabsByProject[projectId] ?? EMPTY_BROWSER_TABS,
  );
  const activeBrowserTabId = useIdeStore(
    (s) => s.activeBrowserTabIdByProject[projectId] ?? null,
  );
  const historyOpen = projectUi.chatHistoryPanelOpen;
  const setProjectPanelSizes = useIdeStore((s) => s.setProjectPanelSizes);
  const setProjectChatHistoryPanelOpen = useIdeStore(
    (s) => s.setProjectChatHistoryPanelOpen,
  );
  // A saved view the Project cannot show is shown as showRightPanelView
  // shows a new request for it.
  const rightPanelView = rightPanelViewFor(project, projectUi.rightPanelView);
  const showRightPanelView = useIdeStore((s) => s.showRightPanelView);
  const closeRightPanel = useIdeStore((s) => s.closeRightPanel);
  const toggleRightPanel = useIdeStore((s) => s.toggleRightPanel);
  const addChat = useIdeStore((s) => s.addChat);
  const addChatBeside = useIdeStore((s) => s.addChatBeside);
  const setActiveChatId = useIdeStore((s) => s.setActiveChatId);
  const toggleProjectMultiChatMode = useIdeStore(
    (s) => s.toggleProjectMultiChatMode,
  );
  const closeChatColumn = useIdeStore((s) => s.closeChatColumn);
  const reorderChatColumns = useIdeStore((s) => s.reorderChatColumns);
  const setChatColumnWidths = useIdeStore((s) => s.setChatColumnWidths);
  const openProjectTerminal = useIdeStore((s) => s.openProjectTerminal);

  // ── Local workspace state ───────────────────────────────────────────
  const [historyPanelWidth, setHistoryPanelWidth] = useState(() =>
    clampChatHistoryPanelWidth(
      projectPanelSizes.chatHistoryPanelWidth ??
        CHAT_HISTORY_PANEL_DEFAULT_WIDTH_PX,
    ),
  );
  const [rightPanelExpandedRequested, setRightPanelExpandedRequested] =
    useState(false);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);

  const chatFolderHasFiles = useChatFolderHasFiles(
    project,
    standaloneChat && active,
  );

  // ── Derived values ──────────────────────────────────────────────────
  const middleVisible = true;
  const mountedChats = useMountedProjectChats({
    activeChatId,
    chats,
    openChatIds,
    projectId,
  });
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
  // A Bot's panel opens from its header.
  const showRightRail = rightVisible || rightRailHasContent;
  // Files open in a chat only once its folder has one.
  const filesAvailable = !standaloneChat || chatFolderHasFiles;
  const leftChromeWidth = ownSidebar ? WORKSPACE_SIDE_NAV_WIDTH_PX : 0;
  const rightRailWidth = showRightRail ? WORKSPACE_SIDE_NAV_WIDTH_PX : 0;
  const rightPanelTransitionEnabledRef = useRef(false);
  const rightPanelTransition = rightPanelTransitionEnabledRef.current
    ? RESERVED_SLIDING_PANEL_TRANSITION
    : "none";
  const savedHistoryPanelWidth = clampChatHistoryPanelWidth(
    projectPanelSizes.chatHistoryPanelWidth ??
      CHAT_HISTORY_PANEL_DEFAULT_WIDTH_PX,
  );

  useEffect(() => {
    if (!historyOpen) {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setProjectChatHistoryPanelOpen(projectId, false);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [historyOpen, projectId, setProjectChatHistoryPanelOpen]);

  useEffect(() => {
    setHistoryPanelWidth(savedHistoryPanelWidth);
  }, [savedHistoryPanelWidth]);

  useEffect(() => {
    if (!active || activeChatId) {
      return;
    }

    addChat(projectId);
  }, [active, activeChatId, addChat, projectId]);

  // ── Refs ─────────────────────────────────────────────────────────────
  const desiredRightWidthRef = useRef(BROWSER_PANEL_DEFAULT_WIDTH_PX);
  const renderedRightWidthRef = useRef(BROWSER_PANEL_DEFAULT_WIDTH_PX);
  const horizontalPanelsRef = useRef<HTMLDivElement | null>(null);
  const chatAreaRef = useRef<HTMLDivElement | null>(null);
  const rightPanelRef = useRef<HTMLDivElement | null>(null);
  const historyButtonRef = useRef<HTMLButtonElement | null>(null);
  const historyPanelRef = useRef<HTMLDivElement | null>(null);
  const isDraggingRef = useRef(false);

  if (!isDraggingRef.current) {
    desiredRightWidthRef.current = projectPanelSizes.rightPanelWidth;
  }

  const markRightPanelDragging = useCallback(() => {
    isDraggingRef.current = true;
  }, []);

  useEffect(() => {
    if (!active || !historyOpen) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }

      if (
        historyPanelRef.current?.contains(target) ||
        historyButtonRef.current?.contains(target) ||
        (target instanceof Element &&
          target.closest(
            '[data-slot="dialog-content"], [data-slot="dropdown-menu-content"]',
          ))
      ) {
        return;
      }

      setProjectChatHistoryPanelOpen(projectId, false);
    };

    document.addEventListener("pointerdown", handlePointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [active, historyOpen, projectId, setProjectChatHistoryPanelOpen]);

  useEffect(() => {
    if (!active && historyOpen) {
      setProjectChatHistoryPanelOpen(projectId, false);
    }
  }, [active, historyOpen, projectId, setProjectChatHistoryPanelOpen]);

  const getHorizontalChromeWidth = useCallback(() => {
    const rightHandleWidth =
      rightVisible && middleVisible && !panelExpanded
        ? PANEL_RESIZE_HANDLE_SIZE_PX
        : 0;
    const rightPadding =
      rightVisible && !panelExpanded ? PANEL_EDGE_PADDING_PX : 0;

    return rightHandleWidth + rightPadding;
  }, [panelExpanded, rightVisible]);

  const getRightPanelMaxWidth = useCallback(() => {
    if (!rightVisible || !middleVisible || panelExpanded) {
      return Number.POSITIVE_INFINITY;
    }

    const containerWidth =
      horizontalPanelsRef.current?.getBoundingClientRect().width ?? 0;
    const availableWidth =
      containerWidth -
      leftChromeWidth -
      rightRailWidth -
      getHorizontalChromeWidth() -
      CHAT_PANEL_MIN_WIDTH_PX;

    return Math.max(BROWSER_PANEL_MIN_WIDTH_PX, availableWidth);
  }, [
    getHorizontalChromeWidth,
    leftChromeWidth,
    panelExpanded,
    rightRailWidth,
    rightVisible,
  ]);

  const syncHorizontalPanelWidths = useCallback(() => {
    if (!rightVisible || !middleVisible || panelExpanded) {
      return;
    }

    const maxRightWidth = getRightPanelMaxWidth();
    const desiredRightWidth = Math.max(
      BROWSER_PANEL_MIN_WIDTH_PX,
      desiredRightWidthRef.current,
    );
    const nextRightWidth = Math.min(maxRightWidth, desiredRightWidth);
    renderedRightWidthRef.current = nextRightWidth;

    const rightPanel = rightPanelRef.current;
    if (rightPanel) {
      rightPanel.style.width = `${nextRightWidth}px`;
      rightPanel.style.maxWidth = `${maxRightWidth}px`;

      const nextSlotWidth = nextRightWidth + PANEL_RESIZE_HANDLE_SIZE_PX;
      const rightPanelTrack = rightPanel.closest("[data-sliding-panel-track]");
      if (rightPanelTrack instanceof HTMLElement) {
        rightPanelTrack.style.width = `${nextSlotWidth}px`;
      }

      const rightPanelSlot = rightPanel.closest("[data-sliding-panel-slot]");
      if (rightPanelSlot instanceof HTMLElement) {
        rightPanelSlot.style.width = `${nextSlotWidth}px`;
      }
    }
  }, [panelExpanded, getRightPanelMaxWidth, rightVisible]);

  const handleRightResizeEnd = useCallback(
    (width: number) => {
      isDraggingRef.current = false;
      desiredRightWidthRef.current = width;
      renderedRightWidthRef.current = width;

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

  const handleHistoryResizeEnd = useCallback(
    (width: number) => {
      setHistoryPanelWidth(width);

      if (!active) {
        return;
      }

      setProjectPanelSizes(projectId, (current) => ({
        ...current,
        chatHistoryPanelWidth: width,
      }));
    },
    [active, projectId, setProjectPanelSizes],
  );

  const closeHistoryPanel = useCallback(() => {
    setProjectChatHistoryPanelOpen(projectId, false);
  }, [projectId, setProjectChatHistoryPanelOpen]);

  const startStandaloneChat = useStartStandaloneChat();
  const projectHostId = getProjectHostId(project);

  const handleAddChat = useCallback(() => {
    // Side by side, a new chat opens in a column beside the others.
    if (multiChat) {
      addChatBeside(projectId);
      return;
    }
    // Alone, a new standalone chat gets a folder of its own, never this one's.
    // A Bot's new chat stays in its home, where its memory is.
    if (standaloneChat) {
      void startStandaloneChat(projectHostId);
      return;
    }

    addChat(projectId);
  }, [
    addChat,
    addChatBeside,
    multiChat,
    projectHostId,
    projectId,
    standaloneChat,
    startStandaloneChat,
  ]);

  const handleToggleMultiChat = useCallback(() => {
    toggleProjectMultiChatMode(projectId);
  }, [projectId, toggleProjectMultiChatMode]);

  const handleActivateChat = useCallback(
    (chatId: string) => {
      setActiveChatId(projectId, chatId);
    },
    [projectId, setActiveChatId],
  );

  const handleChatColumnWidthsChange = useCallback(
    (widths: Record<string, number>) => {
      setChatColumnWidths(projectId, widths);
    },
    [projectId, setChatColumnWidths],
  );

  const handleChatReorder = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (active) {
        reorderChatColumns(projectId, fromIndex, toIndex);
      }
    },
    [active, projectId, reorderChatColumns],
  );

  const handleCloseChat = useCallback(
    (chatId: string) => {
      closeChatColumn(projectId, chatId);
    },
    [closeChatColumn, projectId],
  );

  const handleToggleHistory = useCallback(() => {
    setProjectChatHistoryPanelOpen(projectId, !historyOpen);
  }, [historyOpen, projectId, setProjectChatHistoryPanelOpen]);

  // What the right panel shows is the store's (showRightPanelView): the
  // rail, the shortcuts and the Git tabs toggle a view that is already
  // showing closed. Whether it is expanded is this workspace's.
  const handleToggleRightPanel = useCallback(() => {
    // Nothing to open in a chat that has made nothing yet.
    if (!rightVisible && !rightRailHasContent) return;
    toggleRightPanel(projectId);
  }, [projectId, rightRailHasContent, rightVisible, toggleRightPanel]);

  // Double-clicking the panel's edge gives it an equal share of the space it
  // shares with the chats: half beside one chat, one column's worth beside
  // several (the chat splitters equalize the same way).
  const handleEqualizeRightPanel = useCallback(() => {
    const chatArea = chatAreaRef.current;
    const rightPanel = rightPanelRef.current;
    if (!rightVisible || panelExpanded || !chatArea || !rightPanel) {
      return;
    }

    const mountedChatIds = new Set(mountedChats.map((chat) => chat.id));
    const chatCount = Math.max(
      1,
      openChatIds.filter((chatId) => mountedChatIds.has(chatId)).length,
    );
    const sharedWidth =
      chatArea.getBoundingClientRect().width +
      rightPanel.getBoundingClientRect().width;
    const width = Math.max(
      BROWSER_PANEL_MIN_WIDTH_PX,
      Math.min(getRightPanelMaxWidth(), sharedWidth / (chatCount + 1)),
    );

    desiredRightWidthRef.current = width;
    syncHorizontalPanelWidths();
    handleRightResizeEnd(renderedRightWidthRef.current);
  }, [
    getRightPanelMaxWidth,
    handleRightResizeEnd,
    mountedChats,
    openChatIds,
    panelExpanded,
    rightVisible,
    syncHorizontalPanelWidths,
  ]);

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
  const focusChatInput = useCallback(() => {
    setRightPanelExpandedRequested(false);
    setProjectChatHistoryPanelOpen(projectId, false);
    // After the panels above have closed, so the composer is on screen.
    requestAnimationFrame(() => {
      const root = horizontalPanelsRef.current;
      const column = activeChatId
        ? root?.querySelector(`[data-chat-id="${CSS.escape(activeChatId)}"]`)
        : null;
      const textarea = (column ?? root)?.querySelector<HTMLTextAreaElement>(
        'textarea[name="message"]:not(:disabled)',
      );
      if (!textarea) {
        return;
      }
      textarea.focus();
      const end = textarea.value.length;
      textarea.setSelectionRange(end, end);
    });
  }, [activeChatId, projectId, setProjectChatHistoryPanelOpen]);

  useShortcut("newChat", handleAddChat, active);
  useShortcut("focusChatInput", focusChatInput, active);
  // A standalone chat's history is the Chats sidebar, always on screen.
  useShortcut("toggleChatHistory", handleToggleHistory, active && ownSidebar);
  useShortcut(
    "toggleSideBySide",
    handleToggleMultiChat,
    active && multiChatAvailable,
  );
  useShortcut("toggleSidePanel", handleToggleRightPanel, active);
  // A Bot's folder is its own: its terminal, files, browser and stash are
  // not the user's to open.
  useShortcut("toggleTerminal", handleOpenTerminal, active && !botProject);
  useShortcut(
    "showFiles",
    () => handleSelectRightPanelView("explorer"),
    active && filesAvailable && !botProject,
  );
  useShortcut("showChanges", handleShowChanges, active && !standalone);
  useShortcut("showBrowser", handleShowBrowser, active && !botProject);
  useShortcut("showGit", handleShowGit, active && !standalone);
  useShortcut("showPullRequests", handleShowPullRequest, active && !standalone);
  useShortcut(
    "showStash",
    () => handleSelectRightPanelView("stash"),
    active && !botProject,
  );
  useShortcut(
    "findInFiles",
    () => useIdeStore.getState().openProjectFileSearch(projectId),
    active && filesAvailable && !botProject,
  );

  useEffect(() => {
    rightPanelTransitionEnabledRef.current = true;
  });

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

  useEffect(() => {
    if (!active) return;
    let rafId: number | null = null;
    const update = () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        rafId = null;
        const nextWidth = host?.getBoundingClientRect().width ?? 0;
        setWorkspaceWidth(nextWidth);
        syncHorizontalPanelWidths();
      });
    };
    const observer = new ResizeObserver(update);
    const host = horizontalPanelsRef.current;
    if (host) {
      // ResizeObserver delivers the initial size before paint without forcing
      // a synchronous layout reflow on every workspace activation.
      observer.observe(host);
    }

    window.addEventListener("resize", update);
    const frame = window.requestAnimationFrame(() => {
      if (host) {
        setWorkspaceWidth(host.getBoundingClientRect().width);
      }
      syncHorizontalPanelWidths();
    });

    return () => {
      window.cancelAnimationFrame(frame);
      if (rafId !== null) cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [active, syncHorizontalPanelWidths]);

  const rightPanelMaxWidth = getRightPanelMaxWidth();
  const boundedRightPanelMaxWidth = Number.isFinite(rightPanelMaxWidth)
    ? rightPanelMaxWidth
    : Number.MAX_SAFE_INTEGER;
  // Expanded, the panel covers the chats and the left nav but stops at the
  // right rail, so its buttons still switch views without collapsing it.
  const rightPanelExpandedWidth = Math.max(
    BROWSER_PANEL_MIN_WIDTH_PX,
    workspaceWidth
      ? workspaceWidth - rightRailWidth
      : renderedRightWidthRef.current,
  );

  return (
    <div
      className="relative flex h-full overflow-hidden"
      ref={horizontalPanelsRef}
    >
      {ownSidebar ? (
        <>
          <WorkspaceSideNav
            historyActivity={historyActivity}
            historyButtonRef={historyButtonRef}
            historyHasUnseenChats={historyHasUnseenChats}
            historyOpen={historyOpen}
            multiChat={multiChat}
            onAddChat={handleAddChat}
            onToggleHistory={handleToggleHistory}
            onToggleMultiChat={
              multiChatAvailable ? handleToggleMultiChat : undefined
            }
          />

          <WorkspaceHistoryPanel
            active={active}
            historyOpen={historyOpen}
            historyPanelRef={historyPanelRef}
            historyPanelWidth={historyPanelWidth}
            onChatSelect={closeHistoryPanel}
            onResizeEnd={handleHistoryResizeEnd}
            project={project}
          />
        </>
      ) : null}

      {/* ─── MIDDLE: Chat ─── */}
      <div
        className="min-w-0 flex-1"
        ref={chatAreaRef}
        style={{
          minWidth: middleVisible ? CHAT_PANEL_MIN_WIDTH_PX : 0,
          display: middleVisible ? undefined : "none",
        }}
      >
        <div className="flex h-full w-full flex-col rounded-lg">
          <WorkspaceChatStack
            active={active}
            activeChatId={activeChatId}
            chatColumnWidths={chatColumnWidths}
            mountedChats={mountedChats}
            onActivateChat={handleActivateChat}
            onChatColumnWidthsChange={handleChatColumnWidthsChange}
            onCloseChat={handleCloseChat}
            onChatReorder={handleChatReorder}
            openChatIds={openChatIds}
            project={project}
          />
        </div>
      </div>

      {/* ─── RIGHT: Browser / Explorer ─── */}
      <WorkspaceRightPanel
        active={active}
        panelExpanded={panelExpanded}
        handleVisible={middleVisible}
        maxWidth={
          panelExpanded ? rightPanelExpandedWidth : boundedRightPanelMaxWidth
        }
        onPanelExpandedChange={setRightPanelExpandedRequested}
        onCloseRightPanel={handleCloseRightPanel}
        onResizeEnd={handleRightResizeEnd}
        onResizeStart={markRightPanelDragging}
        onHandleDoubleClick={handleEqualizeRightPanel}
        open={rightVisible}
        project={project}
        rightPanelRef={rightPanelRef}
        rightPanelTransition={rightPanelTransition}
        rightPanelView={rightPanelView}
        width={
          panelExpanded ? rightPanelExpandedWidth : desiredRightWidthRef.current
        }
        widthRef={renderedRightWidthRef}
      />

      {showRightRail ? (
        <WorkspaceRightRail
          active={active}
          botUnread={botProject ? botUnread > 0 : null}
          browserHiddenWithActiveTab={browserHiddenWithActiveTab}
          onOpenTerminal={handleOpenTerminal}
          onSelectRightPanelView={handleSelectRightPanelView}
          projectId={projectId}
          projectPath={project.path}
          rightPanelView={rightPanelView}
          rightVisible={rightVisible}
          showGit={!standalone}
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
