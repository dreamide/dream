import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ProjectConfig } from "@/types/ide";
import { ChatPanel } from "../chat-panel";
import { areProjectsEqualExceptLastUsedAt } from "../ide-state";
import { useIdeStore } from "../ide-store";
import { ChatImages } from "../imagine/chat-image";
import { useShortcut } from "../shortcuts/shortcuts";
import { ChatFileViewer } from "../use-open-project-file";
import {
  BROWSER_PANEL_MIN_WIDTH_PX,
  CHAT_PANEL_MIN_WIDTH_PX,
  EMPTY_TERMINAL_SESSION_IDS,
  PANEL_RESIZE_HANDLE_SIZE_PX,
  RESERVED_SLIDING_PANEL_TRANSITION,
} from "../workspace";
import { WorkspaceSlidingPanel } from "../workspace/sliding-panel";
import { takesKeys } from "../workspace/takes-keys";
import { useMountedProjectChats } from "../workspace/use-mounted-chats";
import { useWorkspaceChat } from "../workspace/use-workspace-chat";
import { useWorkspaceWidth } from "../workspace/use-workspace-width";
import { FileViewer } from "./file-viewer";

/**
 * Stops shells opened for a bot when its view still had a terminal. Nothing
 * shows them now, and a live one keeps the bot from being deleted.
 */
const useNoTerminals = (projectId: string) => {
  const sessionIds = useIdeStore(
    (s) => s.projectTerminalSessionIds[projectId] ?? EMPTY_TERMINAL_SESSION_IDS,
  );
  const closeTerminal = useIdeStore((s) => s.closeProjectTerminal);
  useEffect(() => {
    for (const sessionId of sessionIds) {
      closeTerminal(projectId, sessionId).catch((error) => {
        console.error("Failed to stop a bot's terminal:", error);
      });
    }
  }, [closeTerminal, projectId, sessionIds]);
};

/** A bot: its chat, and beside it the file the user opened from it. */
const BotsWorkspaceComponent = ({
  active,
  project,
}: {
  active: boolean;
  project: ProjectConfig;
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<HTMLElement>(null);
  const width = useWorkspaceWidth(active, rootRef);
  const { focusComposer, mentionInChat, ui } = useWorkspaceChat(
    project,
    active,
    rootRef,
  );
  const { activeChatId, openChatIds } = ui;
  const chats = useMountedProjectChats({
    activeChatId,
    chats: useIdeStore(
      useShallow((s) =>
        s.chats.filter((chat) => chat.projectId === project.id),
      ),
    ),
    openChatIds,
    projectId: project.id,
  });
  const setPanelSizes = useIdeStore((s) => s.setProjectPanelSizes);
  useNoTerminals(project.id);

  // The file stays while the viewer slides shut, and for opening it again.
  const [viewed, setViewed] = useState<{ file: string; opened: number } | null>(
    null,
  );
  const [viewerOpen, setViewerOpen] = useState(false);
  const openFile = useCallback((file: string) => {
    // Opened again, a file is read again: an image can have changed.
    setViewed((current) => ({ file, opened: (current?.opened ?? 0) + 1 }));
    setViewerOpen(true);
  }, []);
  const closeViewer = useCallback(() => {
    if (viewerRef.current?.contains(document.activeElement)) focusComposer();
    setViewerOpen(false);
  }, [focusComposer]);
  const chatImages = useMemo(
    () => ({ projectPath: project.path, show: openFile }),
    [openFile, project.path],
  );

  useShortcut(
    "toggleSidePanel",
    () => (viewerOpen ? closeViewer() : setViewerOpen(true)),
    active && viewed !== null,
  );
  useEffect(() => {
    if (!active || !viewerOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented || takesKeys(event.target)) return;
      event.preventDefault();
      closeViewer();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, closeViewer, viewerOpen]);

  return (
    <div className="flex h-full overflow-hidden" ref={rootRef}>
      <div
        className="min-w-0 flex-1"
        style={{ minWidth: CHAT_PANEL_MIN_WIDTH_PX }}
      >
        <ChatImages.Provider value={chatImages}>
          <ChatFileViewer.Provider value={openFile}>
            {chats.map((chat) => {
              const shown = chat.id === activeChatId;
              return (
                <div
                  aria-hidden={!shown}
                  className={shown ? "h-full" : "hidden"}
                  inert={!shown}
                  key={chat.id}
                >
                  <ChatPanel
                    chat={chat}
                    isActive={active && shown}
                    project={project}
                  />
                </div>
              );
            })}
          </ChatFileViewer.Provider>
        </ChatImages.Provider>
      </div>
      <aside aria-label={viewed?.file} className="shrink-0" ref={viewerRef}>
        <WorkspaceSlidingPanel
          contentMinWidth={BROWSER_PANEL_MIN_WIDTH_PX}
          maxWidth={Math.max(
            BROWSER_PANEL_MIN_WIDTH_PX,
            width - CHAT_PANEL_MIN_WIDTH_PX - PANEL_RESIZE_HANDLE_SIZE_PX,
          )}
          minWidth={BROWSER_PANEL_MIN_WIDTH_PX}
          onResizeEnd={(rightPanelWidth) =>
            setPanelSizes(project.id, (sizes) => ({
              ...sizes,
              rightPanelWidth,
            }))
          }
          open={viewerOpen}
          panelClassName="border-border border-s"
          reserveSpace
          side="right"
          transition={RESERVED_SLIDING_PANEL_TRANSITION}
          width={ui.panelSizes.rightPanelWidth}
        >
          {viewed ? (
            <FileViewer
              active={active && viewerOpen}
              file={viewed.file}
              key={viewed.opened}
              onClose={closeViewer}
              onOpenFile={openFile}
              onUse={mentionInChat}
              project={project}
            />
          ) : null}
        </WorkspaceSlidingPanel>
      </aside>
    </div>
  );
};

export const BotsWorkspace = memo(
  BotsWorkspaceComponent,
  (previous, next) =>
    previous.active === next.active &&
    areProjectsEqualExceptLastUsedAt(previous.project, next.project),
);
BotsWorkspace.displayName = "BotsWorkspace";
