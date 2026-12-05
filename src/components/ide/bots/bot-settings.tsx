// Editing an existing Bot's settings in the Bot modal: its name, model,
// speed, effort, permission limit and instructions, saved together.
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { getApiErrorMessage } from "@/lib/api-client";
import type { AiProvider } from "@/types/ide";
import { botActions } from "./bot-actions";
import type { HostBot } from "./bot-catalog";
import {
  BotAvatarField,
  type BotFormState,
  BotNameField,
  BotSharedFields,
  providerOf,
  useModelGroups,
} from "./bot-fields";

/** What `form` changes of `initial`, as the update a save sends. */
const changesOf = (
  form: BotFormState,
  initial: BotFormState,
  provider: AiProvider,
) => {
  const name = form.name.trim();
  const avatarChanged =
    (form.avatar.image ?? null) !== (initial.avatar.image ?? null) ||
    (form.avatar.color ?? null) !== (initial.avatar.color ?? null) ||
    (form.avatar.emoji ?? null) !== (initial.avatar.emoji ?? null);
  return {
    ...(avatarChanged ? { avatar: form.avatar } : {}),
    ...(name !== initial.name.trim() ? { name } : {}),
    ...(form.model !== initial.model ? { model: form.model, provider } : {}),
    ...(form.modelSpeed !== initial.modelSpeed
      ? { modelSpeed: form.modelSpeed }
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
};

export const EditBotForm = ({
  bot,
  onCancel,
  onDone,
}: {
  bot: HostBot;
  onCancel: () => void;
  onDone: () => void;
}) => {
  const t = useTranslations("bots");
  const groups = useModelGroups();
  const { hostId, id: botId } = bot;
  const [form, setForm] = useState<BotFormState | null>(null);
  // The form as last read: a save sends only what was changed since, so it
  // never undoes another window's change to a field left alone here.
  const [initial, setInitial] = useState<BotFormState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  // The form starts from the Bot as it is, with its instructions read from
  // its home once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once per Bot; later changes to it are its own.
  useEffect(() => {
    let cancelled = false;
    botActions.instructions(hostId, botId).then(
      (instructions) => {
        if (cancelled) return;
        const opened: BotFormState = {
          avatar: { ...bot.avatar },
          hostId,
          instructions,
          model: bot.model,
          modelSpeed: bot.modelSpeed ?? "standard",
          name: bot.name,
          permissionLimit: bot.permissionLimit,
          reasoningEffort: bot.reasoningEffort,
        };
        setInitial(opened);
        setForm(opened);
      },
      (caught: unknown) => {
        if (!cancelled)
          setLoadError(getApiErrorMessage(caught, t("unableToLoad")));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [botId, hostId, t]);

  const changes =
    form && initial
      ? changesOf(form, initial, providerOf(groups, form.model) ?? bot.provider)
      : {};
  const dirty = Object.keys(changes).length > 0;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!form || !dirty || busy || uploadingAvatar || !form.name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await botActions.update(hostId, botId, changes);
      onDone();
    } catch (caught) {
      setError(getApiErrorMessage(caught, t("unableToSave")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="space-y-6" onSubmit={submit}>
      <DialogHeader>
        <DialogTitle className="text-base leading-6">
          {t("settings")}
        </DialogTitle>
      </DialogHeader>
      {form ? (
        <>
          <BotNameField
            idPrefix="bot-settings"
            onChange={(name) =>
              setForm((current) => (current ? { ...current, name } : current))
            }
            value={form.name}
          />
          <BotAvatarField
            botId={botId}
            disabled={busy}
            idPrefix="bot-settings"
            name={form.name}
            onChange={(avatar) =>
              setForm((current) => (current ? { ...current, avatar } : current))
            }
            onUploadingChange={setUploadingAvatar}
            value={form.avatar}
          />
          <BotSharedFields
            form={form}
            groups={groups}
            idPrefix="bot-settings"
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
            busy || uploadingAvatar || !form || !dirty || !form.name.trim()
          }
          type="submit"
        >
          {busy ? <Spinner className="size-4" /> : null}
          {busy ? t("saving") : t("save")}
        </Button>
      </DialogFooter>
    </form>
  );
};
