import { Clock, File } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isAnyModalOpen } from "@/lib/modal-visibility";
import type { ProjectConfig } from "@/types/ide";
import { ChatPanel } from "../chat-panel";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { areProjectsEqualExceptLastUsedAt } from "../ide-state";
import { useIdeStore } from "../ide-store";
import { ChatImages } from "../imagine/chat-image";
import { useShortcut } from "../shortcuts/shortcuts";
import { ChatFileViewer } from "../use-open-project-file";
import {
  CHAT_PANEL_MIN_WIDTH_PX,
  EMPTY_TERMINAL_SESSION_IDS,
  WORKSPACE_SIDE_NAV_WIDTH_PX,
} from "../workspace";
import { WorkspaceNavButton } from "../workspace/nav-button";
import { WorkspaceRightPanel } from "../workspace/right-panel";
import { RightRail } from "../workspace/right-rail";
import { takesKeys } from "../workspace/takes-keys";
import { useMountedProjectChats } from "../workspace/use-mounted-chats";
import { useWorkspaceChat } from "../workspace/use-workspace-chat";
import { useWorkspaceWidth } from "../workspace/use-workspace-width";
import { useBotHistory } from "./bot-history";
import { FileViewer } from "./file-viewer";
import { SchedulesPanel } from "./schedules-panel";
import { useSchedulesAvailable } from "./schedules-store";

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

type BotPanel = "file" | "schedules";

/** The bot's chat and the tool selected on its right rail. */
const BotsWorkspaceComponent = ({
  active,
  project,
}: {
  active: boolean;
  project: ProjectConfig;
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const t = useTranslations("schedules");
  const hasSchedules = useSchedulesAvailable(project.id, active);
  const width = useWorkspaceWidth(active, rootRef);
  const [expanded, setExpanded] = useState(false);
  const showChat = useCallback(() => setExpanded(false), []);
  const toggleExpanded = () => setExpanded((value) => !value);
  const { focusComposer, mentionInChat, ui } = useWorkspaceChat(
    project,
    active,
    rootRef,
    showChat,
  );
  const { activeChatId, openChatIds } = ui;
  const history = useBotHistory(project);
  const chats = useMountedProjectChats({
    activeChatId,
    chats: history.chats,
    openChatIds,
    projectId: project.id,
  });
  const setPanelSizes = useIdeStore((s) => s.setProjectPanelSizes);
  useNoTerminals(project.id);

  // The file stays while the viewer slides shut, and for opening it again.
  const [viewed, setViewed] = useState<{ file: string; opened: number } | null>(
    null,
  );
  const [panel, setPanel] = useState<BotPanel>("schedules");
  const [open, setOpen] = useState(false);
  const schedulesOpen = open && panel === "schedules" && hasSchedules;
  const viewerOpen = open && panel === "file";
  const panelOpen = schedulesOpen || viewerOpen;
  const unread = useChatTurnOutcomes((s) =>
    Array.from(history.bySchedule.values()).some((runs) =>
      runs.some(
        ({ id, schedule }) =>
          id !== activeChatId && (schedule?.unread || s.unread[id]),
      ),
    ),
  );
  const openFile = useCallback((file: string) => {
    // Opened again, a file is read again: an image can have changed.
    setViewed((current) => ({ file, opened: (current?.opened ?? 0) + 1 }));
    setPanel("file");
    setOpen(true);
  }, []);
  const closePanel = useCallback(() => {
    if (panelRef.current?.contains(document.activeElement)) focusComposer();
    setExpanded(false);
    setOpen(false);
  }, [focusComposer]);
  const togglePanel = (next: BotPanel) => {
    if (panelOpen && next === panel) return closePanel();
    setPanel(next);
    setOpen(true);
  };
  const chatImages = useMemo(
    () => ({ projectPath: project.path, show: openFile }),
    [openFile, project.path],
  );

  useShortcut(
    "toggleSidePanel",
    () => togglePanel(hasSchedules ? panel : "file"),
    active && (hasSchedules || viewed !== null),
  );
  useEffect(() => {
    if (!active || !(expanded || viewerOpen)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isAnyModalOpen())
        return;
      if (expanded) showChat();
      else if (!takesKeys(event.target)) closePanel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, closePanel, expanded, showChat, viewerOpen]);

  return (
    <div className="relative flex h-full overflow-hidden" ref={rootRef}>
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
      <aside
        aria-label={
          panel === "file"
            ? viewed?.file
            : hasSchedules
              ? t("title")
              : undefined
        }
        className="shrink-0"
        ref={panelRef}
      >
        <WorkspaceRightPanel
          onResizeEnd={(rightPanelWidth) =>
            setPanelSizes(project.id, (sizes) => ({
              ...sizes,
              rightPanelWidth,
            }))
          }
          open={panelOpen}
          panelExpanded={expanded && panelOpen}
          rightRailWidth={hasSchedules ? WORKSPACE_SIDE_NAV_WIDTH_PX : 0}
          width={ui.panelSizes.rightPanelWidth}
          workspaceWidth={width}
        >
          {hasSchedules && (
            <div
              className={panel === "schedules" ? "h-full" : "hidden"}
              inert={panel !== "schedules"}
            >
              <SchedulesPanel
                expanded={expanded}
                history={history}
                onClose={closePanel}
                onShowChat={showChat}
                onToggleExpanded={toggleExpanded}
                project={project}
              />
            </div>
          )}
          {viewed && panel === "file" ? (
            <FileViewer
              active={active && viewerOpen}
              expanded={expanded}
              file={viewed.file}
              key={viewed.opened}
              onClose={closePanel}
              onOpenFile={openFile}
              onToggleExpanded={toggleExpanded}
              onUse={mentionInChat}
              project={project}
            />
          ) : null}
        </WorkspaceRightPanel>
      </aside>
      {hasSchedules && (
        <RightRail>
          <WorkspaceNavButton
            accent={unread}
            active={schedulesOpen}
            aria-expanded={schedulesOpen}
            onClick={() => togglePanel("schedules")}
            title={t("title")}
          >
            <Clock className="size-4" />
          </WorkspaceNavButton>
          {viewed && (
            <WorkspaceNavButton
              active={viewerOpen}
              aria-expanded={viewerOpen}
              onClick={() => togglePanel("file")}
              title={viewed.file}
            >
              <File className="size-4" />
            </WorkspaceNavButton>
          )}
        </RightRail>
      )}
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
