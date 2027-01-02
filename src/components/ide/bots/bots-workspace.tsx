import { ArrowLeft, ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { isAnyModalOpen } from "@/lib/modal-visibility";
import type { ProjectConfig } from "@/types/ide";
import { ChatPanel } from "../chat-panel";
import {
  areProjectsEqualExceptLastUsedAt,
  getChatsForProject,
} from "../ide-state";
import { useIdeStore } from "../ide-store";
import { ChatImages } from "../imagine/chat-image";
import { useShortcut } from "../shortcuts/shortcuts";
import { ChatFileViewer } from "../use-open-project-file";
import {
  CHAT_PANEL_MIN_WIDTH_PX,
  EMPTY_TERMINAL_SESSION_IDS,
} from "../workspace";
import { WorkspaceRightPanel } from "../workspace/right-panel";
import { takesKeys } from "../workspace/takes-keys";
import { useMountedProjectChats } from "../workspace/use-mounted-chats";
import { useWorkspaceChat } from "../workspace/use-workspace-chat";
import { useWorkspaceWidth } from "../workspace/use-workspace-width";
import { useBots } from "./bot-actions";
import { showBotResults, useBotsView } from "./bots-view";
import { FileViewer } from "./file-viewer";
import { useUnreadResults } from "./use-unread-results";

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

/** Returns from a bot's chat to the results list it came from. */
function BackToResults({ project }: { project: ProjectConfig }) {
  const t = useTranslations("bots");
  // Opened from every bot's results, they are what it goes back to.
  const all = useBotsView(({ botId }) => botId === null);
  const label = all ? t("allResults") : project.name;
  return (
    <Button
      className="max-w-full min-w-0 text-muted-foreground"
      onClick={() => showBotResults(all ? null : project.id)}
      size="sm"
      title={label}
      variant="ghost"
    >
      <ArrowLeft />
      <span className="truncate">{label}</span>
    </Button>
  );
}

/** Advances from a bot's chat to the next unread result in the same list. */
function NextUnreadResult({
  activeChatId,
  project,
}: {
  activeChatId: string | null;
  project: ProjectConfig;
}) {
  const t = useTranslations("bots");
  const revealChat = useIdeStore((s) => s.revealChat);
  const bots = useBots();
  // Opened from every bot's results, advance through every bot's unread ones.
  const all = useBotsView(({ botId }) => botId === null);
  const next = useUnreadResults(
    all ? bots.map(({ id }) => id) : [project.id],
  ).find(({ id }) => id !== activeChatId);
  if (!next) return null;
  return (
    <Button
      className="max-w-full min-w-0 text-muted-foreground"
      onClick={() => void revealChat(next.id, "open")}
      size="sm"
      title={next.title}
      variant="ghost"
    >
      <span className="truncate">{t("nextUnread")}</span>
      <ArrowRight />
    </Button>
  );
}

/** One of a bot's chats, and beside it a file it shows. */
const BotsWorkspaceComponent = ({
  active,
  project,
}: {
  active: boolean;
  project: ProjectConfig;
}) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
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
  const history = useIdeStore(
    useShallow((s) => getChatsForProject(s.chats, project.id)),
  );
  const chats = useMountedProjectChats({
    activeChatId,
    chats: history,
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
  const closePanel = useCallback(() => {
    if (panelRef.current?.contains(document.activeElement)) focusComposer();
    setExpanded(false);
    setViewerOpen(false);
  }, [focusComposer]);
  const chatImages = useMemo(
    () => ({ projectPath: project.path, show: openFile }),
    [openFile, project.path],
  );

  useShortcut(
    "toggleSidePanel",
    () => (viewerOpen ? closePanel() : setViewerOpen(true)),
    active && viewed !== null,
  );
  useEffect(() => {
    if (!active || !viewerOpen) return;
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
        className="flex min-w-0 flex-1 flex-col"
        style={{ minWidth: CHAT_PANEL_MIN_WIDTH_PX }}
      >
        <ChatImages.Provider value={chatImages}>
          <ChatFileViewer.Provider value={openFile}>
            {chats.map((chat) => {
              const shown = chat.id === activeChatId;
              return (
                <div
                  aria-hidden={!shown}
                  className={shown ? "min-h-0 flex-1" : "hidden"}
                  inert={!shown}
                  key={chat.id}
                >
                  <ChatPanel
                    chat={chat}
                    headerLeading={
                      active && shown ? (
                        <BackToResults project={project} />
                      ) : undefined
                    }
                    headerTrailing={
                      active && shown ? (
                        <NextUnreadResult
                          activeChatId={activeChatId}
                          project={project}
                        />
                      ) : undefined
                    }
                    isActive={active && shown}
                    project={project}
                  />
                </div>
              );
            })}
          </ChatFileViewer.Provider>
        </ChatImages.Provider>
      </div>
      <aside aria-label={viewed?.file} className="shrink-0" ref={panelRef}>
        <WorkspaceRightPanel
          onResizeEnd={(rightPanelWidth) =>
            setPanelSizes(project.id, (sizes) => ({
              ...sizes,
              rightPanelWidth,
            }))
          }
          open={viewerOpen}
          panelExpanded={expanded && viewerOpen}
          rightRailWidth={0}
          width={ui.panelSizes.rightPanelWidth}
          workspaceWidth={width}
        >
          {viewed ? (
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
