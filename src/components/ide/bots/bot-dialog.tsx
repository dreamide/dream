// Creating or editing a Bot: where it lives, what it starts from, its name,
// model, permission limit and instructions. Mounted once in the shell; opened
// through bot-dialog-state.ts.
import { useTranslations } from "next-intl";
import { type FormEvent, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { getApiErrorMessage } from "@/lib/api-client";
import { getClientPlatform } from "@/lib/connections/platform";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { useIdeStore } from "../ide-store";
import { useHostChoices } from "../ssh/use-host-choices";
import { isHostReady } from "../store/host-reach";
import { botActions } from "./bot-actions";
import { type BotDialogTarget, useBotDialog } from "./bot-dialog-state";
import {
  BotAvatarField,
  type BotFormState,
  BotNameField,
  BotSharedFields,
  providerOf,
  useModelGroups,
} from "./bot-fields";
import { EditBotForm } from "./bot-settings";
import { BOT_TEMPLATES, type BotTemplateId } from "./bot-templates";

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
        ) : target?.kind === "edit" ? (
          <EditBotForm
            bot={target.bot}
            key={`${target.bot.hostId}:${target.bot.id}`}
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
  const activeHostId = useIdeStore((state) => state.activeHostId);
  const groups = useModelGroups();
  const hostOptions = useHostOptions();
  const [template, setTemplate] = useState<BotTemplateId>("blank");
  const [form, setForm] = useState<BotFormState>(() => {
    const enabled = groups.flatMap((group) => group.models);
    const model = enabled.some((item) => item.id === settings.defaultModel)
      ? settings.defaultModel
      : (enabled[0]?.id ?? "");
    return {
      avatar: {},
      hostId: activeHostId || LOCAL_HOST_ID,
      instructions: "",
      model,
      modelSpeed: settings.defaultModelSpeed,
      name: "",
      permissionLimit: "auto-accept-edits",
      reasoningEffort: settings.defaultReasoningEffort,
    };
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  // The chosen Host can go away while the form is open.
  const hostReady = hostOptions.some((host) => host.id === form.hostId);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const provider = providerOf(groups, form.model);
    const name = form.name.trim();
    if (busy || uploadingAvatar || !name || !provider || !hostReady) return;
    setBusy(true);
    setError(null);
    try {
      const { shown } = await botActions.create(form.hostId, {
        ...(Object.keys(form.avatar).length > 0 ? { avatar: form.avatar } : {}),
        instructions: form.instructions,
        model: form.model,
        modelSpeed: form.modelSpeed,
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
      </DialogHeader>
      <div className="space-y-2">
        <Label htmlFor="new-bot-template">{t("template")}</Label>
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
          <SelectTrigger className="w-full" id="new-bot-template">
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
      <BotNameField
        autoFocus
        idPrefix="new-bot"
        onChange={(name) => setForm((current) => ({ ...current, name }))}
        value={form.name}
      />
      <BotAvatarField
        botId="new-bot"
        disabled={busy}
        idPrefix="new-bot"
        name={form.name}
        onChange={(avatar) => setForm((current) => ({ ...current, avatar }))}
        onUploadingChange={setUploadingAvatar}
        value={form.avatar}
      />
      {hostOptions.length > 1 || !hostReady ? (
        <div className="space-y-2">
          <Label htmlFor="new-bot-host">{t("host")}</Label>
          <Select
            onValueChange={(value) =>
              setForm((current) => ({ ...current, hostId: String(value) }))
            }
            value={form.hostId}
          >
            <SelectTrigger
              aria-invalid={!hostReady}
              className="w-full"
              id="new-bot-host"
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
      <BotSharedFields
        form={form}
        groups={groups}
        idPrefix="new-bot"
        setForm={setForm}
      />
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
          disabled={
            busy ||
            uploadingAvatar ||
            !form.name.trim() ||
            !form.model ||
            !hostReady
          }
          type="submit"
        >
          {busy ? <Spinner className="size-4" /> : null}
          {busy ? t("creating") : t("create")}
        </Button>
      </DialogFooter>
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
