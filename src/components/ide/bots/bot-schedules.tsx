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
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import { ScheduleDialog } from "./schedule-dialog";
import { useSkipText } from "./schedule-note";
import { describeTiming, formatWhen } from "./schedule-timing";
import { changeSchedules, useSchedulesStore } from "./schedules-store";

function ScheduleItem({
  onEdit,
  project,
  schedule,
}: {
  onEdit: () => void;
  project: ProjectConfig;
  schedule: Schedule;
}) {
  const locale = useLocale();
  const common = useTranslations("common");
  const t = useTranslations("schedules");
  const skipText = useSkipText();
  const [deleting, setDeleting] = useState(false);
  const name = scheduleName(schedule);
  const done = schedule.kind === "once" && schedule.nextAt === null;
  const state = done
    ? t("done")
    : !schedule.enabled
      ? t("paused")
      : schedule.nextAt &&
        t("next", { time: formatWhen(schedule.nextAt, locale) });

  const attempt = (request: Promise<unknown>) =>
    request.catch((error) =>
      toast.error(getApiErrorMessage(error, t("failed"))),
    );
  const { id } = schedule;

  return (
    <li className="flex items-center gap-3 border-b py-2.5 last:border-b-0">
      <Clock className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1" title={schedule.prompt}>
        <p
          className={cn(
            "truncate text-sm",
            !schedule.nextAt && "text-muted-foreground",
          )}
        >
          {name}
        </p>
        <p className="text-muted-foreground text-xs">
          {[describeTiming(schedule, locale, t), state]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {schedule.skipped ? (
          <p className="mt-1 text-muted-foreground text-xs">
            {skipText(schedule.skipped)}
          </p>
        ) : null}
      </div>
      <Button
        onClick={() => void attempt(apiClient.startSchedule({ id }))}
        size="sm"
        variant="outline"
      >
        <Play />
        {t("runNow")}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={t("actions", { name })}
              className="text-muted-foreground hover:text-foreground"
              size="icon-sm"
              variant="ghost"
            />
          }
        >
          <Ellipsis />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-max">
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

/** When a bot works by itself; create and edit open a dialog. */
export function BotSchedules({ project }: { project: ProjectConfig }) {
  const t = useTranslations("schedules");
  const schedules = useSchedulesStore((s) => s.byProject[project.id]);
  const [editor, setEditor] = useState<{ schedule: Schedule | null } | null>(
    null,
  );

  return (
    <section aria-label={t("title")} className="mb-10">
      <div className="flex items-center justify-between border-b pb-1">
        <h2 className="font-medium text-sm">{t("title")}</h2>
        <Button
          className="text-muted-foreground"
          onClick={() => setEditor({ schedule: null })}
          size="sm"
          variant="ghost"
        >
          <Plus />
          {t("new")}
        </Button>
      </div>
      {schedules?.length ? (
        <ul>
          {schedules.map((schedule) => (
            <ScheduleItem
              key={schedule.id}
              onEdit={() => setEditor({ schedule })}
              project={project}
              schedule={schedule}
            />
          ))}
        </ul>
      ) : schedules ? (
        <p className="py-3 text-muted-foreground text-sm">{t("empty")}</p>
      ) : null}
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
