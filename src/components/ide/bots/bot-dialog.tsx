import { CHAT_PROMPT_LIMIT } from "@dream/protocol/catalog-entries.js";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { getApiErrorMessage } from "@/lib/api-client";
import { getDesktopApi } from "@/lib/electron";
import { getDefaultModelSelection } from "@/lib/ide-defaults";
import type { ProjectConfig } from "@/types/ide";
import { HostAwayNotice, useHostAway } from "../connection/host-away-notice";
import { useIdeStore } from "../ide-store";
import { ModelSelectionControl } from "../settings/model-selection-control";
import { hostModelGroups } from "../store/host-preferences";
import { botEditor, botsReady, deleteBot } from "./bot-actions";
import { BotIconPicker } from "./bot-icon-picker";

export function BotDialog({
  project,
  onClose,
  remove = false,
}: {
  project?: ProjectConfig;
  onClose: () => void;
  remove?: boolean;
}) {
  const t = useTranslations("bots");
  const app = useTranslations("app");
  const common = useTranslations("common");
  const chat = useTranslations("chat");
  const settings = useIdeStore((s) => s.settings);
  const listings = useIdeStore((s) => s.providerModels);
  const refresh = useIdeStore((s) => s.refreshProviderModels);
  const [save] = useState(() => botEditor(project));
  const [name, setName] = useState(project?.name ?? "");
  const [icon, setIcon] = useState(project?.icon ?? null);
  const [prompt, setPrompt] = useState(project?.defaultChatPrompt ?? "");
  const [model, setModel] = useState(() => {
    const { provider, model, modelSpeed, reasoningEffort } =
      project ?? getDefaultModelSelection(settings);
    return { provider, model, modelSpeed, reasoningEffort };
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!remove) void refresh({});
  }, [refresh, remove]);
  const groups = hostModelGroups(
    settings,
    listings,
    !!getDesktopApi()?.externalOrigin,
  );
  const available = groups.some(
    (g) =>
      g.provider === model.provider &&
      g.models.some((m) => m.id === model.model) &&
      !g.unavailable?.has(model.model),
  );
  const away = useHostAway(project ?? {});
  const blocked = useIdeStore((s) => s.persistenceBlocked);
  const ready = !away && !blocked && botsReady();
  const tooLong = prompt.length > CHAT_PROMPT_LIMIT;
  const keepsModel =
    project &&
    model.model === project.model &&
    model.provider === project.provider;
  const canSubmit =
    ready &&
    !pending &&
    (remove || (!!name.trim() && (available || !!keepsModel) && !tooLong));
  const submit = async () => {
    setPending(true);
    setError("");
    try {
      if (remove && project) {
        const reason = await deleteBot(project.id);
        if (reason) {
          setError(t(reason));
          return;
        }
      } else
        await save({
          ...model,
          name: name.trim(),
          icon,
          defaultChatPrompt: prompt.trim() ? prompt : "",
        });
      onClose();
    } catch (reason) {
      setError(getApiErrorMessage(reason, t("failed")));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!pending && !open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {remove ? t("delete") : project ? t("edit") : t("create")}
            </DialogTitle>
            {project && (
              <DialogDescription>
                {remove ? t("confirm", { name: project.name }) : t("changes")}
              </DialogDescription>
            )}
          </DialogHeader>
          {remove ? (
            <p className="break-all text-muted-foreground text-sm">
              {project?.path}
            </p>
          ) : (
            <fieldset disabled={pending} className="min-w-0 space-y-4">
              <div className="space-y-2">
                <Label htmlFor="bot-name">{common("name")}</Label>
                <div className="flex items-center gap-2">
                  <BotIconPicker
                    bot={{ icon, name, path: project?.path ?? "" }}
                    onChange={setIcon}
                  />
                  <Input
                    id="bot-name"
                    autoFocus
                    required
                    maxLength={200}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="bot-prompt">{t("prompt")}</Label>
                <Textarea
                  id="bot-prompt"
                  className="min-h-32 max-h-[35vh] resize-y"
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  aria-invalid={tooLong}
                />
                {tooLong && (
                  <p role="alert" className="text-destructive text-sm">
                    {prompt.length} / {CHAT_PROMPT_LIMIT}
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="bot-model">{chat("model")}</Label>
                <ModelSelectionControl
                  id="bot-model"
                  groups={groups}
                  value={model}
                  onChange={(next) =>
                    setModel({
                      ...next,
                      provider: next.provider ?? model.provider,
                    })
                  }
                />
              </div>
              {!available && (
                <p role="status" className="text-muted-foreground text-sm">
                  {chat("remoteModelUnavailable", { model: model.model })}
                </p>
              )}
            </fieldset>
          )}
          {away ? (
            <HostAwayNotice away={away} />
          ) : (
            (!ready || error) && (
              <p role="alert" className="text-sm text-destructive">
                {error ||
                  (blocked
                    ? app("workspaceLoadFailed")
                    : chat("promptUnsupported"))}
              </p>
            )
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={onClose}
            >
              {common("cancel")}
            </Button>
            <Button
              type="submit"
              variant={remove ? "destructive" : "default"}
              disabled={!canSubmit}
            >
              {remove
                ? common("delete")
                : project
                  ? common("save")
                  : t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
