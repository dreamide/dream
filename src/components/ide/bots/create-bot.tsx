import { CHAT_PROMPT_LIMIT } from "@dream/protocol/catalog-entries.js";
import {
  SCHEDULE_PROMPT_MAX_LENGTH,
  SCHEDULE_TITLE_MAX_LENGTH,
} from "@dream/protocol/schedule-times.js";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { getDesktopApi } from "@/lib/electron";
import { getDefaultModelSelection } from "@/lib/ide-defaults";
import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import {
  type ChatModelChoice,
  getChatModelOptions,
  resolveChatModelSelection,
} from "../chat/chat-model-selection";
import { HostAwayNotice, useHostAway } from "../connection/host-away-notice";
import { useIdeStore } from "../ide-store";
import { ModelSelectionControl } from "../settings/model-selection-control";
import { hostHasCapability } from "../store/host-capabilities";
import { hostModelGroups } from "../store/host-preferences";
import { botEditor, botsReady } from "./bot-actions";
import { BotIcon } from "./bot-icon";
import { BotIconPicker, COLORS, glyphIcon } from "./bot-icon-picker";
import { showBotResults, useBotsView } from "./bots-view";
import { type TimingDraft, timingDraftOf, timingOf } from "./schedule-timing";
import { problemOf, TimingFields } from "./schedule-timing-fields";
import { changeSchedules, hostKeepsSchedules } from "./schedules-store";

/** Ready-made jobs. Each one's name, line and job are in `bots.templates`. */
const TEMPLATES = [
  {
    icon: glyphIcon("book", COLORS.amber),
    id: "briefing",
    timing: { repeats: "weekdays", time: "08:00" },
  },
  {
    icon: glyphIcon("search", COLORS.blue),
    id: "watch",
    timing: { days: [1], repeats: "weekly", time: "09:00" },
  },
  {
    icon: glyphIcon("rocket", COLORS.violet),
    id: "releases",
    timing: { repeats: "daily", time: "07:30" },
  },
  // Works only when it is given something.
  { icon: glyphIcon("pencil", COLORS.pink), id: "editor", timing: null },
] as const satisfies readonly {
  icon: ProjectConfig["icon"];
  id: string;
  timing: Partial<TimingDraft> | null;
}[];

type Template = (typeof TEMPLATES)[number];

function TemplateButton({
  children,
  icon,
  onClick,
  selected,
  title,
}: {
  children?: ReactNode;
  icon: ReactNode;
  onClick: () => void;
  selected: boolean;
  title: string;
}) {
  return (
    <Button
      aria-pressed={selected}
      className={cn(
        "h-auto w-full items-start justify-start gap-3 whitespace-normal px-3 py-2.5 text-start text-foreground",
        selected &&
          "bg-surface-200 hover:bg-surface-200 dark:bg-surface-800 dark:hover:bg-surface-800",
      )}
      onClick={onClick}
      type="button"
      variant="ghost"
    >
      {icon}
      <span className="min-w-0">
        <span className="block text-sm">{title}</span>
        {children ? (
          <span className="block font-normal text-muted-foreground text-xs leading-5">
            {children}
          </span>
        ) : null}
      </span>
    </Button>
  );
}

/** A page that makes a bot: pick a ready-made job, then adjust it. */
export function CreateBot() {
  const t = useTranslations("bots");
  const app = useTranslations("app");
  const common = useTranslations("common");
  const chatT = useTranslations("chat");
  const schedulesT = useTranslations("schedules");
  const nameId = useId();
  const jobId = useId();
  const modelId = useId();
  const jobRef = useRef<HTMLTextAreaElement>(null);
  const settings = useIdeStore((s) => s.settings);
  const listings = useIdeStore((s) => s.providerModels);
  const refresh = useIdeStore((s) => s.refreshProviderModels);
  const blocked = useIdeStore((s) => s.persistenceBlocked);
  const away = useHostAway({});
  const canSchedule = hostKeepsSchedules();

  const contentOf = (template: Template | null) => ({
    icon: template?.icon ?? null,
    job: template ? t(`templates.${template.id}.job`) : "",
    name: template ? t(`templates.${template.id}.name`) : "",
    scheduled: template?.timing !== null,
    timing: { ...timingDraftOf(null), ...template?.timing },
  });
  const [picked, setPicked] = useState<Template | null>(TEMPLATES[0]);
  const [draft, setDraft] = useState(() => contentOf(TEMPLATES[0]));
  const [choice, setChoice] = useState<ChatModelChoice>(() =>
    getDefaultModelSelection(settings),
  );
  // Kept across retries, so that one form makes one bot.
  const [save] = useState(() => botEditor());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => void refresh({}), [refresh]);

  const remote = !!getDesktopApi()?.externalOrigin;
  const selection = resolveChatModelSelection(
    choice,
    getChatModelOptions(settings, listings, remote),
  );
  const option = selection.selectedModelOption;
  const scheduled = canSchedule && draft.scheduled;
  const limit = scheduled ? SCHEDULE_PROMPT_MAX_LENGTH : CHAT_PROMPT_LIMIT;
  const tooLong = draft.job.length > limit;
  const ready = !away && !blocked && botsReady();
  const canSubmit =
    ready &&
    !pending &&
    draft.name.trim() !== "" &&
    (!scheduled || draft.job.trim() !== "") &&
    !tooLong &&
    (!scheduled || problemOf(draft.timing) === null) &&
    Boolean(option?.installed && !option.unavailable);

  const pick = (template: Template | null) => {
    setPicked(template);
    setDraft(contentOf(template));
    setError("");
  };
  const change = (next: Partial<typeof draft>) =>
    setDraft((current) => ({ ...current, ...next }));

  const submit = async () => {
    // What a ready-made job leaves for the user to say is in brackets.
    const blank = picked && /\[[^\]]+\]/.exec(contentOf(picked).job)?.[0];
    const at = blank ? draft.job.indexOf(blank) : -1;
    if (blank && at >= 0) {
      setError(t("fillIn", { text: blank }));
      jobRef.current?.focus();
      jobRef.current?.setSelectionRange(at, at + blank.length);
      return;
    }
    setPending(true);
    setError("");
    // The first bot brings up the results; this page stays until it is done.
    useBotsView.setState({ creating: true });
    try {
      const name = draft.name.trim();
      const model = {
        model: selection.selectedModel,
        modelSpeed: selection.selectedModelSpeed,
        provider: selection.selectedProvider,
        reasoningEffort: selection.selectedReasoningEffort,
      };
      const id = await save({
        ...model,
        defaultChatPrompt: scheduled ? "" : draft.job.trim(),
        icon: draft.icon,
        name,
      });
      if (scheduled) {
        await changeSchedules(id, () =>
          apiClient.createSchedule({
            ...timingOf(draft.timing),
            ...model,
            permissionMode: "full-access",
            projectId: id,
            prompt: draft.job.trim(),
            references: [],
            skills: [],
            ...(hostHasCapability("schedule-titles") ? { title: name } : {}),
          }),
        );
      }
      // Not if the user went elsewhere meanwhile.
      const { activeProjectId, appView } = useIdeStore.getState();
      if (
        useBotsView.getState().creating &&
        activeProjectId === null &&
        appView === "bots"
      )
        showBotResults(id);
      else useBotsView.setState({ creating: false });
    } catch (reason) {
      setError(getApiErrorMessage(reason, t("failed")));
      setPending(false);
    }
  };

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-4xl px-8 pt-8 pb-20">
        <h1 className="font-semibold text-xl">{t("createTitle")}</h1>
        <p className="mt-1 mb-8 text-muted-foreground text-sm">
          {t("description")}
        </p>
        <div className="grid gap-10 md:grid-cols-[18rem_minmax(0,1fr)]">
          <fieldset
            aria-label={t("templatesLabel")}
            className="min-w-0 space-y-1"
            disabled={pending}
          >
            {TEMPLATES.map((template) => (
              <TemplateButton
                icon={
                  <BotIcon
                    bot={{ icon: template.icon, name: template.id, path: "" }}
                    className="mt-0.5 size-4"
                  />
                }
                key={template.id}
                onClick={() => pick(template)}
                selected={picked === template}
                title={t(`templates.${template.id}.name`)}
              >
                {t(`templates.${template.id}.about`)}
              </TemplateButton>
            ))}
            <TemplateButton
              icon={<Plus className="mt-0.5 size-4 text-muted-foreground" />}
              onClick={() => pick(null)}
              selected={picked === null}
              title={t("blank")}
            />
          </fieldset>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (canSubmit) void submit();
            }}
          >
            <fieldset className="min-w-0 space-y-5" disabled={pending}>
              <div className="space-y-2">
                <Label htmlFor={nameId}>{common("name")}</Label>
                <div className="flex items-center gap-2">
                  <BotIconPicker
                    bot={{ icon: draft.icon, name: draft.name, path: "" }}
                    onChange={(icon) => change({ icon: icon ?? null })}
                  />
                  <Input
                    id={nameId}
                    maxLength={SCHEDULE_TITLE_MAX_LENGTH}
                    onChange={(event) => change({ name: event.target.value })}
                    required
                    value={draft.name}
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor={jobId}>{t("job")}</Label>
                <Textarea
                  aria-invalid={tooLong}
                  className="max-h-[40vh] min-h-36 resize-y"
                  id={jobId}
                  onChange={(event) => change({ job: event.target.value })}
                  ref={jobRef}
                  value={draft.job}
                />
                {tooLong ? (
                  <p className="text-destructive text-sm" role="alert">
                    {draft.job.length} / {limit}
                  </p>
                ) : null}
              </div>
              {canSchedule ? (
                <div className="space-y-3">
                  <ToggleGroup
                    aria-label={schedulesT("title")}
                    onValueChange={([value]) => {
                      if (value) change({ scheduled: value === "schedule" });
                    }}
                    size="sm"
                    value={[scheduled ? "schedule" : "ask"]}
                  >
                    <ToggleGroupItem value="schedule">
                      {t("onSchedule")}
                    </ToggleGroupItem>
                    <ToggleGroupItem value="ask">
                      {t("whenAsked")}
                    </ToggleGroupItem>
                  </ToggleGroup>
                  {scheduled ? (
                    <TimingFields
                      disabled={pending}
                      draft={draft.timing}
                      onChange={(timing) => change({ timing })}
                    />
                  ) : null}
                </div>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor={modelId}>{chatT("model")}</Label>
                <ModelSelectionControl
                  groups={hostModelGroups(settings, listings, remote)}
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
            </fieldset>
            <div className="mt-5 space-y-3">
              {away ? (
                <HostAwayNotice away={away} />
              ) : !ready || error ? (
                <p className="text-destructive text-sm" role="alert">
                  {error ||
                    (blocked
                      ? app("workspaceLoadFailed")
                      : chatT("promptUnsupported"))}
                </p>
              ) : null}
              <Button disabled={!canSubmit} type="submit">
                {t("create")}
              </Button>
            </div>
          </form>
        </div>
      </div>
    </ScrollArea>
  );
}
