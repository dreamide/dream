import { scheduleName } from "@dream/protocol/schedule-times.js";
import {
  Archive,
  Ellipsis,
  FilePenLine,
  FolderOpen,
  Pin,
  PinOff,
  SquarePen,
  Trash2,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import {
  isChatRunning,
  isChatWaitingOnUser,
  selectChatActivity,
} from "../chat-activity";
import { ChatHistoryList } from "../chat-history-list";
import { ChatStatusIndicator } from "../chat-status-indicator";
import { useOpenLocalPath } from "../connection/use-open-local-path";
import { useIdeStore } from "../ide-store";
import { showNamedProject } from "../named-projects";
import { useShortcut } from "../shortcuts/shortcuts";
import { BotDialog } from "./bot-dialog";
import { BotAvatar, BotIcon } from "./bot-icon";
import { BotSchedules } from "./bot-schedules";
import { botTimeline, dayLabel, resultTime } from "./bot-timeline";
import { formatWhen } from "./schedule-timing";
import { hostKeepsSchedules, useSchedulesStore } from "./schedules-store";
import { useIsUnread } from "./use-unread-results";

const COMING_UP = 3;
const PAGE = 50;

/** The next few chats the bots' schedules start. */
function ComingUp({ bots }: { bots: ProjectConfig[] }) {
  const locale = useLocale();
  const t = useTranslations("bots");
  const byProject = useSchedulesStore((s) => s.byProject);
  const upcoming = bots
    .flatMap((bot) =>
      (byProject[bot.id] ?? []).flatMap((schedule) =>
        schedule.nextAt ? { at: schedule.nextAt, bot, schedule } : [],
      ),
    )
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .slice(0, COMING_UP);
  if (!upcoming.length) return null;
  return (
    <section aria-label={t("comingUp")} className="mb-10">
      <h2 className="mb-1 font-medium text-sm">{t("comingUp")}</h2>
      <ul>
        {upcoming.map(({ at, bot, schedule }) => (
          <li
            className="flex items-center gap-4 py-1.5 text-muted-foreground text-sm"
            key={schedule.id}
          >
            <span className="w-36 shrink-0 text-xs tabular-nums">
              {formatWhen(at, locale)}
            </span>
            <BotIcon bot={bot} />
            <span className="truncate">{scheduleName(schedule)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function ResultRow({
  bot,
  chat,
  disclosure,
}: {
  /** Named in the row when it lists more than one bot's results. */
  bot: ProjectConfig | undefined;
  chat: ChatConfig;
  disclosure: ReactNode;
}) {
  const locale = useLocale();
  const projectsT = useTranslations("projects");
  const revealChat = useIdeStore((s) => s.revealChat);
  const deleteChat = useIdeStore((s) => s.deleteChat);
  const toggleChatPinned = useIdeStore((s) => s.toggleChatPinned);
  const titleGenerating = useIdeStore((s) =>
    Boolean(s.titleGeneratingChatIds[chat.id]),
  );
  const activity = useIdeStore(useShallow(selectChatActivity));
  const unread = useIsUnread()(chat);
  const at = new Date(resultTime(chat));
  const detail = [
    // A schedule is often named after its bot.
    bot && bot.name !== chat.title ? bot.name : null,
    chat.schedule && chat.schedule.name !== chat.title
      ? chat.schedule.name
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="group relative flex items-center gap-1 border-b pe-2 hover:bg-muted/50 focus-within:bg-muted/50">
      {disclosure ? (
        <div className="-translate-y-1/2 absolute end-full top-1/2 flex">
          {disclosure}
        </div>
      ) : null}
      <button
        className="flex min-w-0 flex-1 items-start gap-4 px-2 py-3 text-start outline-none focus-visible:ring-[3px] focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500"
        onClick={() => void revealChat(chat.id, "open")}
        type="button"
      >
        <time
          className="w-16 shrink-0 text-muted-foreground text-xs leading-5 tabular-nums"
          dateTime={resultTime(chat)}
          title={formatWhen(resultTime(chat), locale)}
        >
          {new Intl.DateTimeFormat(
            locale,
            // Pinned chats are not under their day.
            chat.pinned
              ? { day: "numeric", month: "short" }
              : { hour: "numeric", minute: "2-digit" },
          ).format(at)}
        </time>
        {bot ? <BotIcon bot={bot} className="mt-0.5 size-4" /> : null}
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              "block truncate text-sm leading-5",
              unread && "font-semibold",
            )}
          >
            {chat.title}
          </span>
          {detail ? (
            <span className="block truncate text-muted-foreground text-xs">
              {detail}
            </span>
          ) : null}
        </span>
        <span className="flex h-5 shrink-0 items-center gap-2">
          {chat.pinned ? (
            <Pin
              aria-label={projectsT("pinnedChat")}
              className="size-3.5 text-muted-foreground"
            />
          ) : null}
          <ChatStatusIndicator
            awaiting={isChatWaitingOnUser(activity, chat.id)}
            completed={unread}
            running={isChatRunning(activity, chat.id)}
            titleGenerating={titleGenerating}
          />
        </span>
      </button>
      {/* In a column of its own, so no click meant for the row lands on it. */}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={projectsT("projectActions", { name: chat.title })}
              className="text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100"
              size="icon-sm"
              variant="ghost"
            />
          }
        >
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
          <DropdownMenuItem onClick={() => toggleChatPinned(chat.id)}>
            {chat.pinned ? <PinOff /> : <Pin />}
            {projectsT(chat.pinned ? "unpinChat" : "pinChat")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => deleteChat(chat.id)}>
            <Archive />
            {projectsT("archiveChat")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** A bot's name and what can be done with it. */
function BotHeader({ bot, shown }: { bot: ProjectConfig; shown: boolean }) {
  const common = useTranslations("common");
  const imagine = useTranslations("imagine");
  const projectsT = useTranslations("projects");
  const workspaceT = useTranslations("workspace");
  const openLocalPath = useOpenLocalPath();
  const addChat = useIdeStore((s) => s.addChat);
  const [dialog, setDialog] = useState<"edit" | "delete" | null>(null);
  const newChat = () => {
    showNamedProject(bot.id);
    addChat(bot.id);
  };
  useShortcut("newChat", newChat, shown);
  return (
    <header className="mb-8 flex items-center gap-4">
      <div className="flex min-w-0 flex-1">
        <h1
          className="flex min-w-0 select-none items-center gap-4 font-semibold text-xl"
          onDoubleClick={() => setDialog("edit")}
        >
          <BotAvatar bot={bot} />
          <span className="truncate">{bot.name}</span>
        </h1>
      </div>
      <Button onClick={newChat} size="sm" variant="outline">
        <SquarePen />
        {workspaceT("newChat")}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={projectsT("projectActions", { name: bot.name })}
              className="text-muted-foreground hover:text-foreground"
              size="icon-sm"
              variant="ghost"
            />
          }
        >
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
          <DropdownMenuItem onClick={() => setDialog("edit")}>
            <FilePenLine />
            {common("edit")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => openLocalPath(bot.path, bot.id)}>
            <FolderOpen />
            {imagine("showFolder")}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setDialog("delete")}>
            <Trash2 />
            {common("delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog ? (
        <BotDialog
          onClose={() => setDialog(null)}
          project={bot}
          remove={dialog === "delete"}
        />
      ) : null}
    </header>
  );
}

/** What the bots' chats came to, day by day: every bot's, or `bot`'s. */
export function BotResults({
  bot,
  bots,
  shown,
}: {
  bot: ProjectConfig | null;
  bots: ProjectConfig[];
  shown: boolean;
}) {
  const locale = useLocale();
  const ai = useTranslations("aiElements");
  const t = useTranslations("bots");
  const projectsT = useTranslations("projects");
  const chats = useIdeStore((s) => s.chats);
  const [limit, setLimit] = useState(PAGE);
  const listed = useMemo(
    () => (bot ? [bot] : bots).map(({ id }) => id),
    [bot, bots],
  );
  const results = useMemo(
    () => botTimeline(chats, new Set(listed), limit),
    [chats, limit, listed],
  );

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-3xl px-8 pt-8 pb-20">
        {bot ? (
          <>
            <BotHeader bot={bot} shown={shown} />
            {hostKeepsSchedules() ? <BotSchedules project={bot} /> : null}
          </>
        ) : (
          <>
            <h1 className="mb-8 font-semibold text-xl">{t("allResults")}</h1>
            <ComingUp bots={bots} />
          </>
        )}
        <div className="-mx-2">
          <ChatHistoryList
            activeChatId={null}
            chats={results.chats}
            emptyLabel={t("noResults")}
            groupOf={(chat) => {
              const label = chat.pinned
                ? projectsT("chatGroupPinned")
                : dayLabel(resultTime(chat), locale);
              return { key: label, label };
            }}
            query=""
            renderChat={(chat, { disclosure }) => (
              <ResultRow
                disclosure={disclosure}
                bot={
                  bot ? undefined : bots.find(({ id }) => id === chat.projectId)
                }
                chat={chat}
              />
            )}
          />
        </div>
        {results.more ? (
          <Button
            className="mt-4 text-muted-foreground"
            onClick={() => setLimit(limit + PAGE)}
            size="sm"
            variant="ghost"
          >
            {ai("showMore")}
          </Button>
        ) : null}
      </div>
    </ScrollArea>
  );
}
