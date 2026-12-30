import {
  History,
  MessageSquarePlus,
  SquareSplitHorizontal,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, type PropsWithChildren, type RefObject } from "react";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";
import type { ChatsActivity } from "../chat-activity";
import { useShortcutTitle } from "../shortcuts/shortcut-keys";
import { NEW_CHAT_BUTTON_CLASS_NAME } from "./constants";
import { WorkspaceNavButton } from "./nav-button";
import { WorkspaceActions } from "./workspace-actions";

export const WorkspaceNavRail = ({ children }: PropsWithChildren) => (
  <aside className="flex w-12 shrink-0 flex-col items-center py-2">
    <div className="flex flex-col items-center gap-1">{children}</div>
    <WorkspaceActions className="mt-auto" />
  </aside>
);

export interface WorkspaceSideNavProps {
  /**
   * What the chats off screen are doing. Only the history lists them, so
   * its button carries their spinner or dot.
   */
  historyActivity: ChatsActivity;
  historyButtonRef: RefObject<HTMLButtonElement | null>;
  historyHasUnseenChats: boolean;
  historyOpen: boolean;
  onAddChat: () => void;
  /** Absent where there are no split chats. */
  onAddSplitChat?: () => void;
  onToggleHistory: () => void;
}

const WorkspaceSideNavImpl = ({
  historyActivity,
  historyButtonRef,
  historyHasUnseenChats,
  historyOpen,
  onAddChat,
  onAddSplitChat,
  onToggleHistory,
}: WorkspaceSideNavProps) => {
  const t = useTranslations("workspace");
  const historyLabel =
    historyActivity === "waiting"
      ? t("chatHistoryWaiting")
      : historyActivity === "running"
        ? t("chatHistoryRunning")
        : t("chatHistory");
  const historyTitle = useShortcutTitle("toggleChatHistory", historyLabel);
  const newChatTitle = useShortcutTitle("newChat", t("newChat"));
  const splitChatTitle = useShortcutTitle(
    "toggleSideBySide",
    t("newSplitChat"),
  );

  return (
    <WorkspaceNavRail>
      <WorkspaceNavButton
        aria-label={historyLabel}
        active={historyOpen}
        accent={historyHasUnseenChats}
        className="relative"
        onClick={onToggleHistory}
        ref={historyButtonRef}
        title={historyTitle}
      >
        <History className="size-4" />
        <HistoryActivityBadge activity={historyActivity} />
      </WorkspaceNavButton>
      <WorkspaceNavButton
        aria-label={t("newChat")}
        className={NEW_CHAT_BUTTON_CLASS_NAME}
        onClick={onAddChat}
        title={newChatTitle}
      >
        <MessageSquarePlus className="size-4" />
      </WorkspaceNavButton>
      {onAddSplitChat ? (
        <WorkspaceNavButton
          aria-label={t("newSplitChat")}
          onClick={onAddSplitChat}
          title={splitChatTitle}
        >
          <SquareSplitHorizontal className="size-4" />
        </WorkspaceNavButton>
      ) : null}
    </WorkspaceNavRail>
  );
};

/** A chat off screen running (spinner) or waiting on its user (amber dot). */
const HistoryActivityBadge = ({ activity }: { activity: ChatsActivity }) =>
  activity ? (
    <span
      aria-hidden
      className="pointer-events-none absolute right-0.5 bottom-0.5 flex size-3 items-center justify-center rounded-full bg-background"
    >
      {activity === "waiting" ? (
        <StatusDot color="amber" pulse />
      ) : (
        <Spinner className="size-2.5 text-muted-foreground" />
      )}
    </span>
  ) : null;

export const WorkspaceSideNav = memo(WorkspaceSideNavImpl);
WorkspaceSideNav.displayName = "WorkspaceSideNav";
