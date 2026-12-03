// Creating a Bot, and one Bot's settings: its name, model, permission limit
// and instructions, and deleting it. Mounted once in the shell; opened
// through bot-dialog-state.ts.
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { getApiErrorMessage } from "@/lib/api-client";
import { getClientPlatform } from "@/lib/connections/platform";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { getModelOptionsForProvider } from "@/lib/ide-defaults";
import type { BotPermissionLimit, ReasoningEffort } from "@/types/ide";
import { PERMISSION_MODE_OPTIONS } from "../chat/permission-selector";
import { useIdeStore } from "../ide-store";
import { ALL_PROVIDERS } from "../ide-types";
import {
  ModelSelectionControl,
  type ModelSelectionGroup,
} from "../settings/model-selection-control";
import { useHostChoices } from "../ssh/use-host-choices";
import { isHostReady } from "../store/host-reach";
import { botActions } from "./bot-actions";
import { useBots } from "./bot-catalog";
import { type BotDialogTarget, useBotDialog } from "./bot-dialog-state";
import { BOT_TEMPLATES, type BotTemplateId } from "./bot-templates";

const INSTRUCTIONS_MAX_CHARS = 20_000;
const NAME_MAX_CHARS = 80;

interface FormState {
  name: string;
  hostId: string;
  model: string;
  reasoningEffort: ReasoningEffort | null;
  permissionLimit: BotPermissionLimit;
  instructions: string;
}

/** The enabled models, by Provider, as Settings offers them. */
const useModelGroups = (): ModelSelectionGroup[] => {
  const settings = useIdeStore((state) => state.settings);
  const providerModels = useIdeStore((state) => state.providerModels);
  return useMemo(
    () =>
      ALL_PROVIDERS.map((provider) => ({
        models: getModelOptionsForProvider(
          provider,
          settings,
          providerModels[provider].models,
        ),
        provider,
      })).filter((group) => group.models.length > 0),
    [providerModels, settings],
  );
};

const providerOf = (groups: ModelSelectionGroup[], model: string) =>
  groups.find((group) => group.models.some((item) => item.id === model))
    ?.provider ?? null;

/** Where a Bot can be created: every ready Host (the Chat rule). */
const useHostOptions = () => {
  const sshT = useTranslations("sshHosts");
  const choices = useHostChoices();
  const hosts = useIdeStore((state) => state.hosts);
  const stateHydrated = useIdeStore((state) => state.stateHydrated);
  const home = useConnectionState(LOCAL_HOST_ID);
  return useMemo(() => {
    const platform = getClientPlatform();
    const ready = (hostId: string) =>
      isHostReady({ hosts, stateHydrated }, hostId, home);
    return [
      {
        id: LOCAL_HOST_ID,
        label:
          platform.kind === "web" ? platform.homeLabel : sshT("localMachine"),
      },
      ...choices.map((host) => ({ id: host.id, label: host.label })),
    ].filter((host) => ready(host.id));
  }, [choices, home, hosts, sshT, stateHydrated]);
};

export const BotDialog = () => {
  const target = useBotDialog((state) => state.target);
  const setTarget = useBotDialog((state) => state.setTarget);
  const close = () => setTarget(null);
  // A write that finishes after its dialog was dismissed, or replaced by
  // another, leaves the dialog shown now alone.
  const closeIfStill = (submitted: BotDialogTarget) => () => {
    if (useBotDialog.getState().target === submitted) setTarget(null);
  };
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) close();
      }}
      open={target !== null}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl sm:p-8">
        {target?.kind === "create" ? (
          <CreateBotForm onCancel={close} onDone={closeIfStill(target)} />
        ) : null}
        {target?.kind === "settings" ? (
          <BotSettingsForm
            botId={target.botId}
            hostId={target.hostId}
            key={`${target.hostId}:${target.botId}`}
            onCancel={close}
            onDone={closeIfStill(target)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
};

const CreateBotForm = ({
  onCancel,
  onDone,
}: {
  onCancel: () => void;
  onDone: () => void;
}) => {
  const t = useTranslations("bots");
  const settings = useIdeStore((state) => state.settings);
  const groups = useModelGroups();
  const hostOptions = useHostOptions();
  const [template, setTemplate] = useState<BotTemplateId>("blank");
  const [form, setForm] = useState<FormState>(() => {
    const enabled = groups.flatMap((group) => group.models);
    const model = enabled.some((item) => item.id === settings.defaultModel)
      ? settings.defaultModel
      : (enabled[0]?.id ?? "");
    return {
      hostId: LOCAL_HOST_ID,
      instructions: "",
      model,
      name: "",
      permissionLimit: "auto-accept-edits",
      reasoningEffort: settings.defaultReasoningEffort,
    };
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The chosen Host can go away while the form is open.
  const hostReady = hostOptions.some((host) => host.id === form.hostId);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const provider = providerOf(groups, form.model);
    const name = form.name.trim();
    if (busy || !name || !provider || !hostReady) return;
    setBusy(true);
    setError(null);
    try {
      const { shown } = await botActions.create(form.hostId, {
        instructions: form.instructions,
        model: form.model,
        name,
        permissionLimit: form.permissionLimit,
        provider,
        reasoningEffort: form.reasoningEffort,
      });
      if (!shown) toast.error(t("unableToShow"));
      onDone();
    } catch (caught) {
      setError(getApiErrorMessage(caught, t("unableToCreate")));
    } finally {
      setBusy(false);
    }
  };

  if (groups.length === 0) {
    return (
      <DialogHeader>
        <DialogTitle className="text-base leading-6">
          {t("createTitle")}
        </DialogTitle>
        <DialogDescription>{t("noModels")}</DialogDescription>
      </DialogHeader>
    );
  }

  return (
    <form className="space-y-6" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle className="text-base leading-6">
          {t("createTitle")}
        </DialogTitle>
        <DialogDescription>{t("createDescription")}</DialogDescription>
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="bot-template">{t("template")}</Label>
        <Select
          onValueChange={(value) => {
            const next = BOT_TEMPLATES.find((item) => item.id === value);
            if (!next) return;
            setTemplate(next.id);
            setForm((current) => ({
              ...current,
              instructions: next.instructions,
            }));
          }}
          value={template}
        >
          <SelectTrigger className="w-full" id="bot-template">
            <SelectValue>{templateLabel(t, template)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            {BOT_TEMPLATES.map((item) => (
              <SelectItem key={item.id} value={item.id}>
                {templateLabel(t, item.id)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <NameField
        onChange={(name) => setForm((current) => ({ ...current, name }))}
        value={form.name}
      />
      {hostOptions.length > 1 || !hostReady ? (
        <div className="space-y-2">
          <Label htmlFor="bot-host">{t("host")}</Label>
          <Select
            onValueChange={(value) =>
              setForm((current) => ({ ...current, hostId: String(value) }))
            }
            value={form.hostId}
          >
            <SelectTrigger
              aria-invalid={!hostReady}
              className="w-full"
              id="bot-host"
            >
              <SelectValue>
                {hostOptions.find((host) => host.id === form.hostId)?.label ??
                  form.hostId}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {hostOptions.map((host) => (
                <SelectItem key={host.id} value={host.id}>
                  {host.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {hostReady ? null : (
            <p className="text-destructive text-xs" role="alert">
              {t("hostNotReady")}
            </p>
          )}
        </div>
      ) : null}
      <SharedFields form={form} groups={groups} setForm={setForm} />
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <DialogFooter>
        <Button
          disabled={busy}
          onClick={onCancel}
          type="button"
          variant="ghost"
        >
          {t("cancel")}
        </Button>
        <Button
          disabled={busy || !form.name.trim() || !form.model || !hostReady}
          type="submit"
        >
          {busy ? <Spinner className="size-4" /> : null}
          {busy ? t("creating") : t("create")}
        </Button>
      </DialogFooter>
    </form>
  );
};

const BotSettingsForm = ({
  botId,
  hostId,
  onCancel,
  onDone,
}: {
  botId: string;
  hostId: string;
  onCancel: () => void;
  onDone: () => void;
}) => {
  const t = useTranslations("bots");
  const groups = useModelGroups();
  const bot = useBots().find(
    (item) => item.id === botId && item.hostId === hostId,
  );
  const [form, setForm] = useState<FormState | null>(null);
  // The form as it opened: a save sends only what was changed in it, so it
  // never undoes another window's change to a field left alone here.
  const [initial, setInitial] = useState<FormState | null>(null);
  const [savedInstructions, setSavedInstructions] = useState<string | null>(
    null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  // The form starts from the Bot as it is, with its instructions read from
  // its home once.
  const ready = bot !== undefined;
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    botActions.instructions(hostId, botId).then(
      (instructions) => {
        if (cancelled) return;
        setSavedInstructions(instructions);
      },
      (caught: unknown) => {
        if (cancelled) return;
        setLoadError(getApiErrorMessage(caught, t("unableToLoad")));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [botId, hostId, ready, t]);
  useEffect(() => {
    if (!bot || savedInstructions === null || form) return;
    const opened: FormState = {
      hostId,
      instructions: savedInstructions,
      model: bot.model,
      name: bot.name,
      permissionLimit: bot.permissionLimit,
      reasoningEffort: bot.reasoningEffort,
    };
    setInitial(opened);
    setForm(opened);
  }, [bot, form, hostId, savedInstructions]);

  if (!bot) {
    return (
      <DialogHeader>
        <DialogTitle className="text-base leading-6">
          {t("settingsTitle")}
        </DialogTitle>
        <DialogDescription>{t("botGone")}</DialogDescription>
      </DialogHeader>
    );
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form || !initial || busy) return;
    const name = form.name.trim();
    if (!name) return;
    const changed = {
      ...(name !== initial.name.trim() ? { name } : {}),
      ...(form.model !== initial.model
        ? {
            model: form.model,
            provider: providerOf(groups, form.model) ?? bot.provider,
          }
        : {}),
      ...(form.reasoningEffort !== initial.reasoningEffort
        ? { reasoningEffort: form.reasoningEffort }
        : {}),
      ...(form.permissionLimit !== initial.permissionLimit
        ? { permissionLimit: form.permissionLimit }
        : {}),
      ...(form.instructions !== initial.instructions
        ? { instructions: form.instructions }
        : {}),
    };
    if (Object.keys(changed).length === 0) {
      onDone();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await botActions.update(hostId, botId, changed);
      onDone();
    } catch (caught) {
      setError(getApiErrorMessage(caught, t("unableToSave")));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await botActions.remove(hostId, bot);
      setConfirmingDelete(false);
      onDone();
    } catch (caught) {
      setConfirmingDelete(false);
      setError(getApiErrorMessage(caught, t("unableToDelete")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="space-y-6" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle className="text-base leading-6">
          {t("settingsTitle")}
        </DialogTitle>
        <DialogDescription>{t("settingsDescription")}</DialogDescription>
      </DialogHeader>
      {form ? (
        <>
          <NameField
            onChange={(name) =>
              setForm((current) => (current ? { ...current, name } : current))
            }
            value={form.name}
          />
          <SharedFields
            form={form}
            groups={groups}
            setForm={(update) =>
              setForm((current) => (current ? update(current) : current))
            }
          />
        </>
      ) : loadError ? (
        <p className="text-destructive text-sm" role="alert">
          {loadError}
        </p>
      ) : (
        <p className="flex items-center gap-2 text-muted-foreground text-sm">
          <Spinner className="size-4" />
          {t("loading")}
        </p>
      )}
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      <DialogFooter className="sm:justify-between">
        <Button
          disabled={busy}
          onClick={() => setConfirmingDelete(true)}
          type="button"
          variant="destructive"
        >
          {t("delete")}
        </Button>
        <div className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button
            disabled={busy}
            onClick={onCancel}
            type="button"
            variant="ghost"
          >
            {t("cancel")}
          </Button>
          <Button disabled={busy || !form || !form.name.trim()} type="submit">
            {busy ? <Spinner className="size-4" /> : null}
            {busy ? t("saving") : t("save")}
          </Button>
        </div>
      </DialogFooter>
      <AlertDialog
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmingDelete(false);
        }}
        open={confirmingDelete}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("deleteTitle", { name: bot.name })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("deleteDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => void remove()}
              variant="destructive"
            >
              {busy ? <Spinner className="size-4" /> : null}
              {t("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
};

const templateLabel = (
  t: ReturnType<typeof useTranslations<"bots">>,
  id: BotTemplateId,
) =>
  ({
    assistant: t("templateAssistant"),
    blank: t("templateBlank"),
    briefing: t("templateBriefing"),
    researcher: t("templateResearcher"),
  })[id];

const NameField = ({
  onChange,
  value,
}: {
  onChange: (value: string) => void;
  value: string;
}) => {
  const t = useTranslations("bots");
  return (
    <div className="space-y-2">
      <Label htmlFor="bot-name">{t("name")}</Label>
      <Input
        autoFocus
        id="bot-name"
        maxLength={NAME_MAX_CHARS}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("namePlaceholder")}
        required
        value={value}
      />
    </div>
  );
};

/** The model, permission limit and instructions, in both forms. */
const SharedFields = ({
  form,
  groups,
  setForm,
}: {
  form: FormState;
  groups: ModelSelectionGroup[];
  setForm: (update: (current: FormState) => FormState) => void;
}) => {
  const t = useTranslations("bots");
  const chatT = useTranslations("chat");
  const permission =
    PERMISSION_MODE_OPTIONS.find(
      (option) => option.value === form.permissionLimit,
    ) ?? PERMISSION_MODE_OPTIONS[1];
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor="bot-model">{t("model")}</Label>
        <ModelSelectionControl
          groups={groups}
          id="bot-model"
          showSpeed={false}
          onChange={(next) =>
            setForm((current) => ({
              ...current,
              model: next.model,
              reasoningEffort: next.reasoningEffort,
            }))
          }
          value={{
            model: form.model,
            modelSpeed: "standard",
            reasoningEffort: form.reasoningEffort,
          }}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="bot-permission-limit">{t("permissionLimit")}</Label>
        <Select
          onValueChange={(value) => {
            const option = PERMISSION_MODE_OPTIONS.find(
              (item) => item.value === value,
            );
            if (option) {
              setForm((current) => ({
                ...current,
                permissionLimit: option.value,
              }));
            }
          }}
          value={form.permissionLimit}
        >
          <SelectTrigger className="w-full sm:w-56" id="bot-permission-limit">
            <SelectValue>
              <span className="flex items-center gap-2">
                <permission.icon className="size-4 shrink-0" />
                {chatT(permission.label)}
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {PERMISSION_MODE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                <span className="flex items-center gap-2">
                  <option.icon className="size-4 shrink-0" />
                  {chatT(option.label)}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">
          {t("permissionLimitDescription")}
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="bot-instructions">{t("instructions")}</Label>
        <Textarea
          className="min-h-40 font-mono text-xs"
          id="bot-instructions"
          maxLength={INSTRUCTIONS_MAX_CHARS}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              instructions: event.target.value,
            }))
          }
          placeholder={t("instructionsPlaceholder")}
          value={form.instructions}
        />
        <p className="text-muted-foreground text-xs">
          {t("instructionsDescription")}
        </p>
      </div>
    </>
  );
};
