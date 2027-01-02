import {
  Archive,
  Clock,
  Pin,
  PinOff,
  SquareSplitHorizontal,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { formatLastActiveTime } from "./activity-time";
import {
  isChatRunning,
  isChatWaitingOnUser,
  selectChatActivity,
} from "./chat-activity";
import { ChatStatusIndicator } from "./chat-status-indicator";
import { useChatTurnOutcomes } from "./chat-turn-outcome";
import { useIdeStore } from "./ide-store";
import { viewOf } from "./project-kind";

/** A chat in its Project's history. */
export const ProjectChatRow = ({
  chat,
  disclosure,
  label,
  onSelect,
  project,
  reserveDisclosureSpace,
}: {
  chat: ChatConfig;
  disclosure: ReactNode;
  /** Shown in place of the title and the time it was last active. */
  label?: string;
  onSelect?: () => void;
  project: ProjectConfig;
  reserveDisclosureSpace: boolean;
}) => {
  const locale = useLocale();
  const projectsT = useTranslations("projects");
  const relativeTimeFormatter = useMemo(
    () =>
      new Intl.RelativeTimeFormat(locale, { numeric: "auto", style: "narrow" }),
    [locale],
  );
  const { activeChatId, openChatIds } = useIdeStore(
    (s) => s.projects.find((item) => item.id === project.id)?.ui ?? project.ui,
  );
  const setActiveChatId = useIdeStore((s) => s.setActiveChatId);
  const openSplitChat = useIdeStore((s) => s.openSplitChat);
  const deleteChat = useIdeStore((s) => s.deleteChat);
  const toggleChatPinned = useIdeStore((s) => s.toggleChatPinned);
  const titleGenerating = useIdeStore((s) =>
    Boolean(s.titleGeneratingChatIds[chat.id]),
  );
  const activity = useIdeStore(useShallow(selectChatActivity));
  const unread =
    useChatTurnOutcomes((s) => Boolean(s.unread[chat.id])) ||
    chat.schedule?.unread;
  const splitChatsAvailable = viewOf(project).split;
  const isActiveChat = chat.id === activeChatId;
  const isOpenChat = openChatIds.includes(chat.id);
  // Running or waiting, here or on the host, whether or not
  // this window follows the turn (chat-activity.ts).
  const isRunning = isChatRunning(activity, chat.id);
  const isAwaiting = isChatWaitingOnUser(activity, chat.id);
  const isCompleted = Boolean(unread) && !isActiveChat;
  const canOpenSplitChat = splitChatsAvailable && !isOpenChat;
  const lastActiveAt = chat.updatedAt || chat.createdAt;

  return (
    <div
      className={cn(
        "group relative min-w-0 rounded-md border border-transparent",
        isActiveChat || isOpenChat || isRunning
          ? "bg-muted"
          : "hover:bg-surface-50 dark:hover:bg-surface-900",
      )}
    >
      {disclosure && (
        <div className="-translate-y-1/2 absolute start-1 top-1/2 z-10 flex">
          {disclosure}
        </div>
      )}
      <button
        className={cn(
          "w-full rounded-[inherit] pe-3 py-2 text-left",
          reserveDisclosureSpace ? "ps-9" : "ps-3",
        )}
        onClick={(event) => {
          // As links do: Cmd or Ctrl opens it beside what is shown.
          if (splitChatsAvailable && (event.metaKey || event.ctrlKey)) {
            openSplitChat(project.id, chat.id);
          } else {
            setActiveChatId(project.id, chat.id);
          }
          onSelect?.();
          if (event.detail > 0) {
            event.currentTarget.blur();
          }
        }}
        type="button"
      >
        <div
          className={cn(
            "flex min-w-0 items-center gap-2",
            label ? "group-focus-within:pr-16 group-hover:pr-16" : "pr-16",
            canOpenSplitChat && "group-hover:pr-24 group-focus-within:pr-24",
          )}
        >
          {chat.pinned ? (
            <Pin
              aria-label={projectsT("pinnedChat")}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          ) : null}
          <ChatStatusIndicator
            awaiting={isAwaiting}
            completed={isCompleted}
            running={isRunning}
            titleGenerating={titleGenerating}
          />
          {chat.schedule && !label ? (
            <Clock
              aria-label={projectsT("scheduledChat")}
              className="size-3.5 shrink-0 text-muted-foreground"
            />
          ) : null}
          <p className="min-w-0 flex-1 truncate text-sm leading-5">
            {label ?? chat.title}
          </p>
        </div>
        <span className="-translate-y-1/2 absolute top-1/2 right-3 text-right text-muted-foreground text-xs group-hover:opacity-0 group-focus-within:opacity-0">
          {label
            ? null
            : formatLastActiveTime(lastActiveAt, relativeTimeFormatter)}
        </span>
      </button>
      <div className="-translate-y-1/2 absolute top-1/2 right-2 flex gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
        {canOpenSplitChat ? (
          <Button
            aria-label={projectsT("openNamedSplitChat", { name: chat.title })}
            className="size-7 rounded-md p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation();
              openSplitChat(project.id, chat.id);
              onSelect?.();
            }}
            size="icon-sm"
            title={projectsT("openSplitChat")}
            type="button"
            variant="ghost"
          >
            <SquareSplitHorizontal className="size-3.5" />
          </Button>
        ) : null}
        <Button
          aria-label={projectsT(
            chat.pinned ? "unpinNamedChat" : "pinNamedChat",
            { name: chat.title },
          )}
          aria-pressed={chat.pinned}
          className="size-7 rounded-md p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={(event) => {
            event.stopPropagation();
            if (event.detail > 0) {
              event.currentTarget.blur();
            }
            toggleChatPinned(chat.id);
          }}
          size="icon-sm"
          title={projectsT(chat.pinned ? "unpinChat" : "pinChat")}
          type="button"
          variant="ghost"
        >
          {chat.pinned ? (
            <PinOff className="size-3.5" />
          ) : (
            <Pin className="size-3.5" />
          )}
        </Button>
        <Button
          aria-label={projectsT("archiveNamedChat", {
            name: chat.title,
          })}
          className="size-7 rounded-md p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={(event) => {
            event.stopPropagation();
            deleteChat(chat.id);
          }}
          size="icon-sm"
          title={projectsT("archiveChat")}
          type="button"
          variant="ghost"
        >
          <Archive className="size-3.5" />
        </Button>
      </div>
    </div>
  );
};
