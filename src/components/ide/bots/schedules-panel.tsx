import { scheduleName } from "@dream/protocol/schedule-times.js";
import type { Schedule } from "@dream/protocol/types/schedules.js";
import {
  ChevronDown,
  ChevronRight,
  Clock,
  Ellipsis,
  FilePenLine,
  Pause,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { StatusDot } from "@/components/ui/status-dot";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { ChatHistoryList } from "../chat-history-list";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { ConfirmationDialog } from "../confirmation-dialog";
import { AppShellPlaceholder } from "../ide-helpers";
import { byPinnedThenCreated } from "../ide-state";
import { ProjectChatRow } from "../project-chat-row";
import { RightPanelHeader } from "../right-panel-header";
import type { useBotHistory } from "./bot-history";
import { ScheduleDialog } from "./schedule-dialog";
import { useSkipText } from "./schedule-note";
import { describeTiming, formatWhen } from "./schedule-timing";
import { changeSchedules } from "./schedules-store";

/** A schedule's chats listed before "Show more". */
const RECENT_CHATS = 5;

function ScheduleItem({
  activeChatId,
  chats,
  onEdit,
  onShowChat,
  project,
  schedule,
}: {
  activeChatId: string | null;
  /** The chats it started and their subagents' chats, newest first. */
  chats: ChatConfig[];
  onEdit: () => void;
  onShowChat: () => void;
  project: ProjectConfig;
  schedule: Schedule;
}) {
  const locale = useLocale();
  const ai = useTranslations("aiElements");
  const common = useTranslations("common");
  const t = useTranslations("schedules");
  const skipText = useSkipText();
  const unreadHere = useChatTurnOutcomes((s) => s.unread);
  const [expanded, setExpanded] = useState<boolean>();
  const [all, setAll] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const name = scheduleName(schedule);
  const done = schedule.kind === "once" && schedule.nextAt === null;
  const unread = chats.some(
    ({ id, schedule }) =>
      id !== activeChatId && (unreadHere[id] || schedule?.unread),
  );
  const open =
    expanded ?? (unread || chats.some(({ id }) => id === activeChatId));
  // A subagent's chat goes with the chat that started it.
  const started = chats.filter((chat) => chat.schedule);
  const hidden = new Set(
    all
      ? []
      : started
          .slice(RECENT_CHATS)
          .filter((chat) => chat.id !== activeChatId)
          .map((chat) => chat.id),
  );
  const shown = chats.filter(
    (chat) =>
      !hidden.has(chat.id) &&
      !(chat.delegatedByChatId && hidden.has(chat.delegatedByChatId)),
  );

  const attempt = (request: Promise<unknown>) =>
    request.catch((error) =>
      toast.error(getApiErrorMessage(error, t("failed"))),
    );
  const { id } = schedule;

  return (
    <li className="min-w-0">
      <div className="relative rounded-md hover:bg-muted focus-within:bg-muted">
        <button
          aria-expanded={chats.length ? open : undefined}
          className="flex w-full min-w-0 items-start gap-2 rounded-[inherit] py-1.5 ps-2 pe-9 text-left"
          onClick={chats.length ? () => setExpanded(!open) : onEdit}
          title={schedule.prompt}
          type="button"
        >
          <span className="mt-0.5 shrink-0 text-muted-foreground">
            {chats.length ? (
              open ? (
                <ChevronDown className="size-4" />
              ) : (
                <ChevronRight className="size-4" />
              )
            ) : (
              <Clock className="size-4" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span
              className={cn(
                "block truncate text-sm leading-5",
                !schedule.nextAt && "text-muted-foreground",
              )}
            >
              {name}
            </span>
            <span className="block truncate text-muted-foreground text-xs">
              {describeTiming(schedule, locale, t)}
              {done
                ? ` · ${t("done")}`
                : schedule.enabled
                  ? null
                  : ` · ${t("paused")}`}
            </span>
          </span>
          {!open && unread ? (
            <StatusDot
              aria-label={t("unread")}
              className="mt-1.5"
              color="green"
            />
          ) : null}
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                aria-label={t("actions", { name })}
                className="absolute end-1 top-1 size-7 p-0 text-muted-foreground hover:text-foreground"
                size="icon-sm"
                variant="ghost"
              />
            }
          >
            <Ellipsis />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-max">
            <DropdownMenuItem
              onClick={() => void attempt(apiClient.startSchedule({ id }))}
            >
              <Play />
              {t("runNow")}
            </DropdownMenuItem>
            {done ? null : (
              <DropdownMenuItem
                onClick={() =>
                  void attempt(
                    changeSchedules(project.id, () =>
                      apiClient.pauseSchedule({ id, paused: schedule.enabled }),
                    ),
                  )
                }
              >
                {schedule.enabled ? <Pause /> : <Clock />}
                {t(schedule.enabled ? "pause" : "resume")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={onEdit}>
              <FilePenLine />
              {common("edit")}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => setDeleting(true)}>
              <Trash2 />
              {common("delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {schedule.skipped ? (
        <p className="py-1 ps-7.5 pe-2 text-muted-foreground text-xs">
          {skipText(schedule.skipped)}
        </p>
      ) : null}
      {open && shown.length > 0 ? (
        <div className="ms-3 border-s ps-2">
          <ChatHistoryList
            activeChatId={activeChatId}
            chats={shown}
            emptyLabel={null}
            query=""
            renderChat={(chat, options) => (
              <ProjectChatRow
                {...options}
                chat={chat}
                onSelect={onShowChat}
                label={
                  chat.schedule &&
                  [
                    formatWhen(chat.schedule.startedAt, locale),
                    chat.title === chat.schedule.name ? null : chat.title,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                }
                project={project}
              />
            )}
          />
          {hidden.size > 0 || all ? (
            <Button
              className="text-muted-foreground"
              onClick={() => setAll(!all)}
              size="xs"
              variant="ghost"
            >
              {ai(all ? "showLess" : "showMore")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <ConfirmationDialog
        cancelLabel={common("cancel")}
        confirmLabel={common("delete")}
        description={t("deleteConfirm", { name })}
        onConfirm={() => {
          setDeleting(false);
          void attempt(
            changeSchedules(project.id, () => apiClient.deleteSchedule({ id })),
          );
        }}
        onOpenChange={setDeleting}
        open={deleting}
        title={t("deleteTitle")}
        variant="destructive"
      />
    </li>
  );
}

/** Lists the bot's schedules and their chats; create and edit open a dialog. */
export function SchedulesPanel({
  expanded,
  history,
  onClose,
  onShowChat,
  onToggleExpanded,
  project,
}: {
  expanded: boolean;
  history: ReturnType<typeof useBotHistory>;
  onClose: () => void;
  onShowChat: () => void;
  onToggleExpanded: () => void;
  project: ProjectConfig;
}) {
  const common = useTranslations("common");
  const t = useTranslations("schedules");
  const { activeChatId, bySchedule, schedules } = history;
  const [editor, setEditor] = useState<{ schedule: Schedule | null } | null>(
    null,
  );

  return (
    <section
      aria-label={t("title")}
      className="flex h-full flex-col overflow-hidden"
    >
      <RightPanelHeader
        expanded={expanded}
        icon={Clock}
        onClose={onClose}
        onToggleExpanded={onToggleExpanded}
        title={t("title")}
      >
        <Button
          aria-label={t("new")}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => setEditor({ schedule: null })}
          size="icon-sm"
          title={t("new")}
          variant="ghost"
        >
          <Plus />
        </Button>
      </RightPanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto" data-right-panel-body>
        {schedules?.length ? (
          <ul className="space-y-1 p-3">
            {schedules.map((schedule) => (
              <ScheduleItem
                activeChatId={activeChatId}
                chats={(bySchedule.get(schedule.id) ?? []).toSorted(
                  byPinnedThenCreated,
                )}
                key={schedule.id}
                onEdit={() => setEditor({ schedule })}
                onShowChat={onShowChat}
                project={project}
                schedule={schedule}
              />
            ))}
          </ul>
        ) : schedules ? (
          <div
            className="flex flex-col items-center gap-3 px-4 py-8 text-center"
            role="status"
          >
            <p className="text-muted-foreground text-sm">{t("empty")}</p>
            <Button
              onClick={() => setEditor({ schedule: null })}
              size="sm"
              variant="outline"
            >
              <Plus />
              {t("new")}
            </Button>
          </div>
        ) : (
          <div className="p-3" role="status">
            <AppShellPlaceholder message={common("loading")} />
          </div>
        )}
      </div>
      {editor ? (
        <ScheduleDialog
          key={editor.schedule?.id ?? "new"}
          onClose={() => setEditor(null)}
          project={project}
          schedule={editor.schedule}
        />
      ) : null}
    </section>
  );
}
