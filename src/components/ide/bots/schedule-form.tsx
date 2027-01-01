import {
  nextScheduleTime,
  SCHEDULE_MIN_INTERVAL_MINUTES,
  validateSchedule,
} from "@dream/protocol/schedule-times.js";
import type { Schedule } from "@dream/protocol/types/schedules.js";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { DEFAULT_SPARKLES_PALETTE } from "@/lib/sparkles-palettes";
import type { ProjectConfig } from "@/types/ide";
import { ChatComposer } from "../chat/chat-composer";
import {
  type ChatModelChoice,
  resolveChatModelSelection,
} from "../chat/chat-model-selection";
import { useChatModelOptions } from "../chat/chat-panel-hooks";
import type { ComposerDraft } from "../chat/composer-draft";
import { serializeForProvider } from "../chat/provider-skills";
import type { ChatTodoSummary } from "../chat/todo-list";
import { useHostAway } from "../connection/host-away-notice";
import { useIdeStore } from "../ide-store";
import {
  formatWhen,
  localTimezone,
  REPEATS,
  type Repeats,
  type TimingDraft,
  timingDraftOf,
  timingOf,
  WEEKDAYS,
  weekdayName,
} from "./schedule-timing";
import { changeSchedules } from "./schedules-store";

const NO_TODOS: ChatTodoSummary = {
  completedCount: 0,
  currentCount: 0,
  currentTaskNumber: 0,
  todos: [],
  totalCount: 0,
};

const FIELD_CLASS_NAME = "h-8 w-auto text-xs md:text-xs";

/** What is wrong with a draft's times, as a message key, or null. */
const problemOf = (draft: TimingDraft) => {
  const timing = timingOf(draft);
  // Nothing entered yet says so by itself.
  if (!timing.spec) return "empty";
  const code = validateSchedule(timing);
  return code === null
    ? null
    : code === "too-frequent"
      ? "tooFrequent"
      : code === "in-the-past"
        ? "past"
        : "invalid";
};

function TimingFields({
  disabled,
  draft,
  onChange,
}: {
  disabled: boolean;
  draft: TimingDraft;
  onChange: (draft: TimingDraft) => void;
}) {
  const locale = useLocale();
  const t = useTranslations("schedules");
  const problem = problemOf(draft);
  const next = problem ? null : nextScheduleTime(timingOf(draft), new Date());
  return (
    <fieldset
      className="flex min-w-0 flex-wrap items-center gap-2 border-surface-300 border-b px-3 py-2 dark:border-surface-700"
      disabled={disabled}
    >
      <Select
        disabled={disabled}
        onValueChange={(repeats) =>
          onChange({ ...draft, repeats: repeats as Repeats })
        }
        value={draft.repeats}
      >
        <SelectTrigger aria-label={t("repeats")} className="text-xs" size="sm">
          {t(draft.repeats)}
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false} side="top">
          {REPEATS.map((repeats) => (
            <SelectItem className="text-xs" key={repeats} value={repeats}>
              {t(repeats)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {draft.repeats === "once" ? (
        <Input
          aria-label={t("date")}
          className={FIELD_CLASS_NAME}
          onChange={(event) =>
            onChange({ ...draft, onceAt: event.target.value })
          }
          type="datetime-local"
          value={draft.onceAt}
        />
      ) : draft.repeats === "custom" ? (
        <Input
          aria-label={t("cron")}
          className={`${FIELD_CLASS_NAME} w-40 font-mono`}
          onChange={(event) => onChange({ ...draft, cron: event.target.value })}
          placeholder="0 9 * * 1"
          spellCheck={false}
          title={t("cron")}
          value={draft.cron}
        />
      ) : draft.repeats === "hourly" ? null : (
        <Input
          aria-label={t("time")}
          className={FIELD_CLASS_NAME}
          onChange={(event) => onChange({ ...draft, time: event.target.value })}
          type="time"
          value={draft.time}
        />
      )}
      {draft.repeats === "weekly" ? (
        <ToggleGroup
          aria-label={t("days")}
          className="w-full flex-wrap gap-0.5"
          disabled={disabled}
          multiple
          onValueChange={(days) => {
            // A week with no days has no times.
            if (days.length > 0) onChange({ ...draft, days: days.map(Number) });
          }}
          size="sm"
          value={draft.days.map(String)}
        >
          {WEEKDAYS.map((day) => (
            <ToggleGroupItem
              className="flex-1 px-1"
              key={day}
              value={String(day)}
            >
              {weekdayName(day, locale)}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      ) : null}
      {draft.repeats !== "once" && draft.timezone !== localTimezone() ? (
        <span className="text-muted-foreground text-xs">{draft.timezone}</span>
      ) : null}
      <span
        className={
          problem && problem !== "empty"
            ? "text-destructive text-xs"
            : "text-muted-foreground text-xs"
        }
        role="status"
      >
        {problem === "empty"
          ? null
          : problem
            ? t(problem, { minutes: SCHEDULE_MIN_INTERVAL_MINUTES })
            : next &&
              t("next", { time: formatWhen(next.toISOString(), locale) })}
      </span>
    </fieldset>
  );
}

/** A schedule has its own draft, independent of the chat beside it. */
export function ScheduleForm({
  active,
  onClose,
  project,
  schedule,
}: {
  active: boolean;
  onClose: () => void;
  project: ProjectConfig;
  schedule: Schedule | null;
}) {
  const locale = useLocale();
  const common = useTranslations("common");
  const t = useTranslations("schedules");
  const hostAway = useHostAway(project);
  const isActive = active && !hostAway;
  const options = useChatModelOptions(isActive, project);
  const defaultPermissionMode = useIdeStore(
    (s) => s.settings.defaultPermissionMode,
  );
  const [draft, setDraft] = useState<ComposerDraft>(() => ({
    references: (schedule?.references ?? []) as ComposerDraft["references"],
    text: schedule?.prompt ?? "",
  }));
  const [timing, setTiming] = useState(() => timingDraftOf(schedule));
  const [choice, setChoice] = useState<ChatModelChoice>(schedule ?? project);
  const [permissionMode, setPermissionMode] = useState(
    schedule?.permissionMode ??
      project.defaultPermissionMode ??
      defaultPermissionMode,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selection = resolveChatModelSelection(choice, options);
  const option = selection.selectedModelOption;
  const canSave =
    isActive &&
    !saving &&
    draft.text.trim() !== "" &&
    problemOf(timing) === null &&
    Boolean(option?.installed && !option.unavailable);
  const inputId = `schedule-prompt-${project.id}`;
  useEffect(() => {
    const input = document.querySelector<HTMLTextAreaElement>(
      `#${CSS.escape(inputId)} textarea`,
    );
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  }, [inputId]);

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      const provider = selection.selectedProvider;
      const prompt = await serializeForProvider(draft, provider, {
        projectPath: project.path,
      });
      const fields = {
        ...timingOf(timing),
        model: selection.selectedModel,
        modelSpeed: selection.selectedModelSpeed,
        permissionMode,
        prompt: prompt.text,
        provider,
        reasoningEffort: selection.selectedReasoningEffort,
        references: prompt.references,
        skills: prompt.skills,
      };
      await changeSchedules(project.id, () =>
        schedule
          ? apiClient.updateSchedule({ ...fields, id: schedule.id })
          : apiClient.createSchedule({ ...fields, projectId: project.id }),
      );
      if (!schedule) {
        const next = nextScheduleTime(fields, new Date());
        if (next)
          toast.success(
            t("next", { time: formatWhen(next.toISOString(), locale) }),
          );
      }
      onClose();
    } catch (reason) {
      setError(getApiErrorMessage(reason, t("failed")));
      setSaving(false);
    }
  };

  return (
    <ChatComposer
      chatProvider={choice.provider}
      className="p-3"
      contextUsedTokens={0}
      contextWindow={0}
      draft={draft}
      fields={
        <>
          <TimingFields
            disabled={!isActive || saving}
            draft={timing}
            onChange={setTiming}
          />
          {error ? (
            <p className="px-3 pt-2 text-destructive text-xs" role="alert">
              {error}
            </p>
          ) : null}
        </>
      }
      footerActions={
        <>
          <Button
            disabled={saving}
            onClick={onClose}
            size="sm"
            type="button"
            variant="ghost"
          >
            {common("cancel")}
          </Button>
          <Button disabled={!canSave} form={inputId} size="sm" type="submit">
            {schedule ? common("save") : t("create")}
          </Button>
        </>
      }
      hideUsageAndContext
      isActive={isActive && !saving}
      isProcessing={false}
      modelId=""
      modelSelection={selection}
      onDraftChange={setDraft}
      onModelChange={({ id, provider }) =>
        setChoice({
          model: id,
          modelSpeed: "standard",
          provider,
          reasoningEffort: null,
        })
      }
      onModelSpeedChange={(modelSpeed) => setChoice({ ...choice, modelSpeed })}
      onPermissionModeChange={setPermissionMode}
      onReasoningEffortChange={(reasoningEffort) =>
        setChoice({ ...choice, reasoningEffort })
      }
      onSubmit={save}
      permissionMode={permissionMode}
      projectPath={project.path}
      promptDomId={`schedule-form-${project.id}`}
      promptInputDomId={inputId}
      promptPlaceholder={t("prompt")}
      sends={false}
      sparklesPalette={DEFAULT_SPARKLES_PALETTE}
      status="ready"
      todoSummary={NO_TODOS}
    />
  );
}
