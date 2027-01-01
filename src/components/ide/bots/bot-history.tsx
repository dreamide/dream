import { scheduleName } from "@dream/protocol/schedule-times.js";
import type { Schedule } from "@dream/protocol/types/schedules.js";
import {
  Clock,
  Ellipsis,
  FilePenLine,
  Pause,
  Play,
  Plus,
  Trash2,
} from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useMemo, useState } from "react";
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
import { byPinnedThenCreated, byPinnedThenRecent } from "../ide-state";
import { useIdeStore } from "../ide-store";
import { ProjectChatRow } from "../project-chat-row";
import { groupScheduleChats } from "./schedule-chats";
import { useSkipText } from "./schedule-note";
import { describeTiming, formatWhen } from "./schedule-timing";
import {
  changeSchedules,
  hostKeepsSchedules,
  openScheduleForm,
  useProjectSchedules,
} from "./schedules-store";

/** A schedule's chats listed before "Show more". */
const RECENT_CHATS = 5;

/** Shows the form in the bot's empty chat, for a new schedule or `id`. */
const editSchedule = (projectId: string, id: string | null) => {
  const chatId = useIdeStore.getState().addChat(projectId);
  if (chatId) openScheduleForm(chatId, id);
};

const Heading = ({
  children,
  label,
}: {
  children?: ReactNode;
  label: string;
}) => (
  <div className="flex h-7 items-center justify-between ps-2">
    <h3 className="font-medium text-muted-foreground text-xs">{label}</h3>
    {children}
  </div>
);

function ScheduleItem({
  activeChatId,
  chats,
  project,
  schedule,
}: {
  activeChatId: string | null;
  /** The chats it started and their subagents' chats, newest first. */
  chats: ChatConfig[];
  project: ProjectConfig;
  schedule: Schedule;
}) {
  const locale = useLocale();
  const ai = useTranslations("aiElements");
  const common = useTranslations("common");
  const t = useTranslations("schedules");
  const skipText = useSkipText();
  const unreadHere = useChatTurnOutcomes((s) => s.unread);
  const [open, setOpen] = useState(true);
  const [all, setAll] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const name = scheduleName(schedule.prompt);
  const done = schedule.kind === "once" && schedule.nextAt === null;
  const unread = chats.some(
    ({ id, schedule }) =>
      id !== activeChatId && (unreadHere[id] || schedule?.unread),
  );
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
      <div className="group relative rounded-md hover:bg-surface-50 focus-within:bg-surface-50 dark:hover:bg-surface-900 dark:focus-within:bg-surface-900">
        <button
          aria-expanded={open}
          className="flex w-full min-w-0 items-start gap-2 rounded-[inherit] py-1.5 ps-2 pe-9 text-left"
          onClick={() => setOpen(!open)}
          title={schedule.prompt}
          type="button"
        >
          <Clock
            aria-hidden
            className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
          />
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
                className="absolute end-1 top-1 size-7 p-0 text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100"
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
            <DropdownMenuItem onClick={() => editSchedule(project.id, id)}>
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

/** Under the selected bot: its schedules with their chats, then the rest. */
export function BotHistory({ project }: { project: ProjectConfig }) {
  const common = useTranslations("common");
  const t = useTranslations("schedules");
  const allChats = useIdeStore((s) => s.chats);
  const activeChatId = useIdeStore(
    (s) =>
      (s.projects.find((item) => item.id === project.id) ?? project).ui
        .activeChatId,
  );
  const schedules = useProjectSchedules(project.id);
  const { bySchedule, others } = useMemo(
    () =>
      groupScheduleChats(
        allChats.filter(
          (chat) => chat.deletedAt === null && chat.projectId === project.id,
        ),
        schedules,
      ),
    [allChats, project.id, schedules],
  );
  const history = (
    <ChatHistoryList
      activeChatId={activeChatId}
      chats={others.toSorted(byPinnedThenRecent)}
      emptyLabel={null}
      query=""
      renderChat={(chat, options) => (
        <ProjectChatRow {...options} chat={chat} project={project} />
      )}
    />
  );
  if (!hostKeepsSchedules())
    return (
      <div className="my-1 ms-4 border-s ps-2 empty:hidden">{history}</div>
    );
  return (
    <div className="my-1 ms-4 space-y-2 border-s ps-2">
      <section aria-label={t("title")}>
        <Heading label={t("title")}>
          <Button
            aria-label={t("new")}
            className="text-muted-foreground"
            onClick={() => editSchedule(project.id, null)}
            size="icon-xs"
            title={t("new")}
            variant="ghost"
          >
            <Plus />
          </Button>
        </Heading>
        <ul className="space-y-1">
          {schedules?.map((schedule) => (
            <ScheduleItem
              activeChatId={activeChatId}
              chats={(bySchedule.get(schedule.id) ?? []).toSorted(
                byPinnedThenCreated,
              )}
              key={schedule.id}
              project={project}
              schedule={schedule}
            />
          ))}
        </ul>
      </section>
      {others.some((chat) => chat.messageCount > 0 || chat.schedule) ? (
        <section aria-label={common("chats")}>
          <Heading label={common("chats")} />
          {history}
        </section>
      ) : null}
    </div>
  );
}
