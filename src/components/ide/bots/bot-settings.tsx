// A Bot's settings, on its profile's Settings tab: its name, model,
// permission limit and instructions, saved together, and deleting it.
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { getApiErrorMessage } from "@/lib/api-client";
import type { AiProvider } from "@/types/ide";
import { botActions } from "./bot-actions";
import type { HostBot } from "./bot-catalog";
import { BotDeleteDialog } from "./bot-delete-dialog";
import {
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
  return {
    ...(name !== initial.name.trim() ? { name } : {}),
    ...(form.model !== initial.model ? { model: form.model, provider } : {}),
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

export const BotSettingsTab = ({ bot }: { bot: HostBot }) => {
  const t = useTranslations("bots");
  const groups = useModelGroups();
  const { hostId, id: botId } = bot;
  const [form, setForm] = useState<BotFormState | null>(null);
  // The form as last read or saved: a save sends only what was changed
  // since, so it never undoes another window's change to a field left
  // alone here.
  const [initial, setInitial] = useState<BotFormState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // The form starts from the Bot as it is, with its instructions read from
  // its home once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once per Bot; later changes to it are its own.
  useEffect(() => {
    let cancelled = false;
    botActions.instructions(hostId, botId).then(
      (instructions) => {
        if (cancelled) return;
        const opened: BotFormState = {
          hostId,
          instructions,
          model: bot.model,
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
    if (!form || !dirty || busy || !form.name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await botActions.update(hostId, botId, changes);
      const saved = { ...form, name: form.name.trim() };
      setInitial(saved);
      setForm(saved);
    } catch (caught) {
      setError(getApiErrorMessage(caught, t("unableToSave")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-8">
      <form className="space-y-6" onSubmit={submit}>
        <p className="text-muted-foreground text-xs">
          {t("settingsDescription")}
        </p>
        {form ? (
          <>
            <BotNameField
              idPrefix="bot-settings"
              onChange={(name) =>
                setForm((current) => (current ? { ...current, name } : current))
              }
              value={form.name}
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
        {form ? (
          <div className="flex justify-end gap-2">
            {dirty ? (
              <Button
                disabled={busy}
                onClick={() => {
                  setForm(initial);
                  setError(null);
                }}
                type="button"
                variant="ghost"
              >
                {t("discardChanges")}
              </Button>
            ) : null}
            <Button
              disabled={busy || !dirty || !form.name.trim()}
              type="submit"
            >
              {busy ? <Spinner className="size-4" /> : null}
              {busy ? t("saving") : t("save")}
            </Button>
          </div>
        ) : null}
      </form>
      <section className="space-y-3 border-surface-200 border-t pt-6 dark:border-surface-800">
        <div className="space-y-1">
          <h3 className="font-medium text-sm">{t("delete")}</h3>
          <p className="text-muted-foreground text-xs">
            {t("deleteDescription")}
          </p>
        </div>
        <Button
          onClick={() => setDeleting(true)}
          type="button"
          variant="destructive"
        >
          {t("deleteEllipsis")}
        </Button>
      </section>
      <BotDeleteDialog
        bot={deleting ? bot : null}
        onClose={() => setDeleting(false)}
      />
    </div>
  );
};
