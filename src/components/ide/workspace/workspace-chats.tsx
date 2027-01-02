import { type ReactNode, useCallback, useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ProjectConfig } from "@/types/ide";
import { chatsActivityOf, selectChatActivity } from "../chat-activity";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { useIdeStore } from "../ide-store";
import { viewOf } from "../project-kind";
import { useShortcut } from "../shortcuts/shortcuts";
import {
  CHAT_HISTORY_PANEL_DEFAULT_WIDTH_PX,
  CHAT_PANEL_MIN_WIDTH_PX,
  clampChatHistoryPanelWidth,
} from "../workspace";
import { WorkspaceChatStack } from "./chat-stack";
import { WorkspaceHistoryPanel } from "./history-panel";
import { WorkspaceSideNav } from "./side-nav";
import { useMountedProjectChats } from "./use-mounted-chats";

/** Code and Imagine share the chat rail, floating history and split columns.
 * The Chats view supplies its own history in the shell. */
export function WorkspaceChats({
  active,
  children,
  newChat,
  project,
  showChat,
  ui,
}: {
  active: boolean;
  children?: ReactNode;
  newChat: () => void;
  project: ProjectConfig;
  showChat: () => void;
  ui: ProjectConfig["ui"];
}) {
  const projectId = project.id;
  const view = viewOf(project);
  const {
    activeChatId,
    openChatIds,
    chatColumnWidths,
    chatHistoryPanelOpen: historyOpen,
  } = ui;
  const chats = useIdeStore(
    useShallow((s) => s.chats.filter((chat) => chat.projectId === projectId)),
  );
  const historyHasUnseenChats = useChatTurnOutcomes((s) =>
    chats.some((chat) => chat.deletedAt === null && Boolean(s.unread[chat.id])),
  );
  // A chat off screen shows its own spinner only in the history; the
  // history's button says one is going.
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
  const setProjectPanelSizes = useIdeStore((s) => s.setProjectPanelSizes);
  const setProjectChatHistoryPanelOpen = useIdeStore(
    (s) => s.setProjectChatHistoryPanelOpen,
  );
  const addSplitChat = useIdeStore((s) => s.addSplitChat);
  const setActiveChatId = useIdeStore((s) => s.setActiveChatId);
  const closeChatColumn = useIdeStore((s) => s.closeChatColumn);
  const closeOtherChatColumns = useIdeStore((s) => s.closeOtherChatColumns);
  const reorderChatColumns = useIdeStore((s) => s.reorderChatColumns);
  const setChatColumnWidths = useIdeStore((s) => s.setChatColumnWidths);
  const mountedChats = useMountedProjectChats({
    activeChatId,
    chats,
    openChatIds,
    projectId,
  });
  const historyPanelWidth = clampChatHistoryPanelWidth(
    ui.panelSizes.chatHistoryPanelWidth ?? CHAT_HISTORY_PANEL_DEFAULT_WIDTH_PX,
  );

  const historyButtonRef = useRef<HTMLButtonElement | null>(null);
  const historyPanelRef = useRef<HTMLDivElement | null>(null);
  const closeHistoryPanel = useCallback(() => {
    setProjectChatHistoryPanelOpen(projectId, false);
  }, [projectId, setProjectChatHistoryPanelOpen]);

  useEffect(() => {
    if (!historyOpen) return;
    if (!active) {
      closeHistoryPanel();
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeHistoryPanel();
    };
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

      closeHistoryPanel();
    };
    window.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [active, historyOpen, closeHistoryPanel]);

  const handleHistoryResizeEnd = useCallback(
    (width: number) => {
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
  const handleAddSplitChat = useCallback(() => {
    showChat();
    addSplitChat(projectId);
  }, [addSplitChat, projectId, showChat]);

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

  const handleCloseOtherChats = useCallback(
    (chatId: string) => {
      closeOtherChatColumns(projectId, chatId);
    },
    [closeOtherChatColumns, projectId],
  );

  const handleToggleHistory = useCallback(() => {
    if (!historyOpen) showChat();
    setProjectChatHistoryPanelOpen(projectId, !historyOpen);
  }, [historyOpen, projectId, setProjectChatHistoryPanelOpen, showChat]);

  useShortcut(
    "toggleChatHistory",
    handleToggleHistory,
    active && !view.sidebar,
  );
  useShortcut("toggleSideBySide", handleAddSplitChat, active && view.split);

  return (
    <>
      {!view.sidebar ? (
        <>
          <WorkspaceSideNav
            historyActivity={historyActivity}
            historyButtonRef={historyButtonRef}
            historyHasUnseenChats={historyHasUnseenChats}
            historyOpen={historyOpen}
            onAddChat={newChat}
            onToggleHistory={handleToggleHistory}
            onAddSplitChat={view.split ? handleAddSplitChat : undefined}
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

      <div
        className="min-w-0 flex-1"
        style={{ minWidth: CHAT_PANEL_MIN_WIDTH_PX }}
      >
        <div className="flex h-full w-full flex-col rounded-lg">
          {children}
          <WorkspaceChatStack
            active={active}
            activeChatId={activeChatId}
            chatColumnWidths={chatColumnWidths}
            mountedChats={mountedChats}
            onActivateChat={handleActivateChat}
            onChatColumnWidthsChange={handleChatColumnWidthsChange}
            onCloseChat={handleCloseChat}
            onCloseOtherChats={handleCloseOtherChats}
            onChatReorder={handleChatReorder}
            openChatIds={openChatIds}
            project={project}
          />
        </div>
      </div>
    </>
  );
}
