import {
  nextScheduleTime,
  SCHEDULE_TITLE_MAX_LENGTH,
  scheduleName,
} from "@dream/protocol/schedule-times.js";
import type { Schedule } from "@dream/protocol/types/schedules.js";
import { useLocale, useTranslations } from "next-intl";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { getDesktopApi } from "@/lib/electron";
import type { ProjectConfig } from "@/types/ide";
import {
  type ChatModelChoice,
  resolveChatModelSelection,
} from "../chat/chat-model-selection";
import { useChatModelOptions } from "../chat/chat-panel-hooks";
import type { ComposerDraft } from "../chat/composer-draft";
import { MentionPromptTextarea } from "../chat/composer-mentions";
import { serializeForProvider } from "../chat/provider-skills";
import { HostAwayNotice, useHostAway } from "../connection/host-away-notice";
import { useIdeStore } from "../ide-store";
import { ModelSelectionControl } from "../settings/model-selection-control";
import { hostHasCapability } from "../store/host-capabilities";
import { hostModelGroups } from "../store/host-preferences";
import { formatWhen, timingDraftOf, timingOf } from "./schedule-timing";
import { problemOf, TimingFields } from "./schedule-timing-fields";
import { changeSchedules } from "./schedules-store";

/**
 * Creates or edits a bot schedule in a dialog, keeping its own prompt draft
 * independent of the chat beside it. Mount only while open (keyed by schedule).
 */
export function ScheduleDialog({
  onClose,
  project,
  schedule,
}: {
  onClose: () => void;
  project: ProjectConfig;
  schedule: Schedule | null;
}) {
  const locale = useLocale();
  const chatT = useTranslations("chat");
  const common = useTranslations("common");
  const savedPromptsT = useTranslations("savedPrompts");
  const t = useTranslations("schedules");
  const titleId = useId();
  const promptId = useId();
  const modelId = useId();
  const hostAway = useHostAway(project);
  const isActive = !hostAway;
  const supportsTitle = hostHasCapability("schedule-titles");
  const settings = useIdeStore((s) => s.settings);
  const listings = useIdeStore((s) => s.providerModels);
  const options = useChatModelOptions(isActive, project);
  const groups = useMemo(
    () =>
      hostModelGroups(settings, listings, !!getDesktopApi()?.externalOrigin),
    [listings, settings],
  );
  const [title, setTitle] = useState(() =>
    schedule ? schedule.title || scheduleName(schedule) : "",
  );
  const [draft, setDraft] = useState<ComposerDraft>(() => ({
    references: (schedule?.references ?? []) as ComposerDraft["references"],
    text: schedule?.prompt ?? "",
  }));
  const [timing, setTiming] = useState(() => timingDraftOf(schedule));
  const [choice, setChoice] = useState<ChatModelChoice>(schedule ?? project);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const selection = resolveChatModelSelection(choice, options);
  const option = selection.selectedModelOption;
  const canSave =
    isActive &&
    !saving &&
    (!supportsTitle || title.trim() !== "") &&
    draft.text.trim() !== "" &&
    problemOf(timing) === null &&
    Boolean(option?.installed && !option.unavailable);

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
        permissionMode: "full-access" as const,
        prompt: prompt.text,
        provider,
        reasoningEffort: selection.selectedReasoningEffort,
        references: prompt.references,
        skills: prompt.skills,
        ...(supportsTitle ? { title: title.trim() } : {}),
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
    <Dialog
      onOpenChange={(open) => {
        if (!saving && !open) onClose();
      }}
      open
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogHeader>
            <DialogTitle>{schedule ? t("edit") : t("new")}</DialogTitle>
          </DialogHeader>

          <fieldset
            className="min-w-0 space-y-4"
            disabled={!isActive || saving}
            inert={!isActive || saving}
          >
            {supportsTitle ? (
              <div className="space-y-2">
                <Label htmlFor={titleId}>{common("title")}</Label>
                <Input
                  aria-label={common("title")}
                  autoFocus
                  disabled={!isActive || saving}
                  id={titleId}
                  maxLength={SCHEDULE_TITLE_MAX_LENGTH}
                  onChange={(event) => setTitle(event.target.value)}
                  required
                  value={title}
                />
              </div>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor={promptId}>{savedPromptsT("promptLabel")}</Label>
              <MentionPromptTextarea
                autoFocus={!supportsTitle}
                disabled={!isActive || saving}
                draft={draft}
                id={promptId}
                name="message"
                onDraftChange={setDraft}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.metaKey || event.ctrlKey)
                  ) {
                    event.preventDefault();
                    void save();
                  }
                }}
                placeholder={t("prompt")}
                projectPath={project.path}
                provider={selection.selectedProvider}
              />
            </div>

            <TimingFields
              disabled={!isActive || saving}
              draft={timing}
              onChange={setTiming}
            />

            <div className="space-y-4 border-t pt-4">
              <div className="space-y-2">
                <Label htmlFor={modelId}>{chatT("model")}</Label>
                <ModelSelectionControl
                  groups={groups}
                  id={modelId}
                  onChange={(next) =>
                    setChoice({
                      model: next.model,
                      modelSpeed: next.modelSpeed,
                      provider: next.provider ?? selection.selectedProvider,
                      reasoningEffort: next.reasoningEffort,
                    })
                  }
                  value={{
                    model: selection.selectedModel,
                    modelSpeed: selection.selectedModelSpeed,
                    provider: selection.selectedProvider,
                    reasoningEffort: selection.selectedReasoningEffort,
                  }}
                />
                {option?.unavailable ? (
                  <p className="text-muted-foreground text-xs" role="status">
                    {chatT("remoteModelUnavailable", { model: option.label })}
                  </p>
                ) : null}
              </div>
            </div>
          </fieldset>

          {hostAway ? (
            <HostAwayNotice away={hostAway} />
          ) : error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              disabled={saving}
              onClick={onClose}
              type="button"
              variant="outline"
            >
              {common("cancel")}
            </Button>
            <Button disabled={!canSave} type="submit">
              {schedule ? common("save") : t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
