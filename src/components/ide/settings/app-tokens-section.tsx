/**
 * This computer's App tokens, on Settings > Connections beside its paired
 * devices: credentials for apps and scripts that call the host's Hub API.
 * Each carries a Grant (packages/host/src/host/auth/grants.js): an access level,
 * which Projects it reaches and the most a run it starts may do. A new
 * token is shown once; revoking one ends its access and open streams.
 */

import type { AppTokenRecord } from "@dream/protocol/types/remote-access.js";
import { KeyRound, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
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
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
  type ApiClient,
  apiClient,
  getApiErrorMessage,
} from "@/lib/api-client";
import { cn } from "@/lib/utils";
import {
  CopyField,
  SCOPE_CHOICES,
  type ScopeChoice,
} from "./remote-access-section";
import { SettingsGroup } from "./settings-shared";

type ReachChoice = "own" | "all";
type CeilingChoice = AppTokenRecord["ceiling"];

const REACH_CHOICES = [
  { value: "own", label: "reachOwn", hint: "reachOwnHint" },
  { value: "all", label: "reachAll", hint: "reachAllHint" },
] as const satisfies readonly {
  value: ReachChoice;
  label: string;
  hint: string;
}[];

const CEILING_LABELS = {
  ask: "ceilingAsk",
  "auto-accept-edits": "ceilingEdits",
  "full-access": "ceilingFull",
} as const satisfies Record<CeilingChoice, string>;

const CEILINGS = Object.keys(CEILING_LABELS) as CeilingChoice[];

/** A choice among labelled options, as the pairing dialog shows them. */
const Choices = <T extends string>({
  id,
  label,
  onChange,
  options,
  value,
}: {
  id: string;
  label: string;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string; hint?: string }[];
  value: T;
}) => (
  <div className="grid gap-1.5">
    <Label id={id}>{label}</Label>
    <RadioGroup
      aria-labelledby={id}
      className="gap-2"
      onValueChange={(next) => {
        const found = options.find((option) => option.value === next);
        if (found) onChange(found.value);
      }}
      value={value}
    >
      {options.map((option) => (
        <Label
          className={cn(
            "flex cursor-pointer items-start gap-3 rounded-md border px-3 py-2.5 font-normal",
            option.value === value && "border-primary",
          )}
          key={option.value}
        >
          <RadioGroupItem className="mt-0.5" value={option.value} />
          <span className="grid gap-0.5">
            <span className="font-medium text-sm">{option.label}</span>
            {option.hint ? (
              <span className="text-muted-foreground text-xs">
                {option.hint}
              </span>
            ) : null}
          </span>
        </Label>
      ))}
    </RadioGroup>
  </div>
);

export const AppTokensSection = ({
  api = apiClient,
}: {
  api?: Pick<ApiClient, "appTokens" | "appTokenCreate" | "appTokenRevoke">;
}) => {
  const t = useTranslations("appTokens");
  const remoteT = useTranslations("remote");
  const [tokens, setTokens] = useState<AppTokenRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<ScopeChoice>("operate");
  const [reach, setReach] = useState<ReachChoice>("own");
  const [ceiling, setCeiling] = useState<CeilingChoice>("auto-accept-edits");
  const [origins, setOrigins] = useState("");
  const [pendingRevoke, setPendingRevoke] = useState<AppTokenRecord | null>(
    null,
  );

  const load = useCallback(async () => {
    try {
      const { tokens: listed } = await api.appTokens({});
      // Live ones: an ended token is listed until the host prunes it.
      const now = Date.now();
      setTokens(
        listed.filter(
          (token) =>
            !token.revokedAt &&
            !(token.expiresAt && Date.parse(token.expiresAt) <= now),
        ),
      );
    } catch (cause) {
      setError(getApiErrorMessage(cause, t("loadFailed")));
    }
  }, [api, t]);
  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setCreated(null);
    setName("");
    setScope("operate");
    setReach("own");
    setCeiling("auto-accept-edits");
    setOrigins("");
    setError(null);
    setCreateOpen(true);
  };

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await api.appTokenCreate({
        ceiling,
        name: name.trim() || undefined,
        origins: origins
          .split(",")
          .map((origin) => origin.trim())
          .filter(Boolean),
        reach,
        scopes: [scope],
      });
      setCreated(result.token);
      await load();
    } catch (cause) {
      setError(getApiErrorMessage(cause, t("createFailed")));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (token: AppTokenRecord) => {
    setBusy(true);
    setError(null);
    try {
      await api.appTokenRevoke({ tokenId: token.id });
      setTokens((current) => current.filter((item) => item.id !== token.id));
    } catch (cause) {
      setError(getApiErrorMessage(cause, t("revokeFailed")));
    } finally {
      setBusy(false);
    }
  };

  const scopeLabel = (scopes: string[]) =>
    scopes.includes("manage")
      ? remoteT("scopeManage")
      : scopes.includes("operate")
        ? remoteT("scopeOperate")
        : remoteT("scopeView");
  const reachLabel = (token: AppTokenRecord) =>
    token.reach.mode === "all"
      ? t("reachAll")
      : token.reach.mode === "own"
        ? t("reachOwn")
        : t("reachNamed", { count: token.reach.projectIds.length });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="font-medium text-base">
            {t("title")}
            <span className="ml-2 font-normal text-muted-foreground text-xs">
              {t("count", { count: tokens.length })}
            </span>
          </h3>
          <p className="text-muted-foreground text-sm">{t("description")}</p>
        </div>
        <Button disabled={busy} onClick={openCreate} size="sm" type="button">
          <KeyRound className="size-4" />
          {t("create")}
        </Button>
      </div>

      <SettingsGroup>
        {tokens.length === 0 ? (
          <p className="px-4 py-8 text-center text-muted-foreground text-sm">
            {t("none")}
          </p>
        ) : null}
        {tokens.map((token) => (
          <div className="flex items-center gap-3 px-4 py-3" key={token.id}>
            <KeyRound className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium text-sm">{token.name}</div>
              <div className="text-muted-foreground text-xs">
                {scopeLabel(token.scopes)} · {reachLabel(token)} ·{" "}
                {t(CEILING_LABELS[token.ceiling])} ·{" "}
                {token.lastUsedAt
                  ? t("lastUsed", {
                      time: new Date(token.lastUsedAt).toLocaleString(),
                    })
                  : t("neverUsed")}
              </div>
            </div>
            <Button
              aria-label={t("revokeTitle", { name: token.name })}
              disabled={busy}
              onClick={() => setPendingRevoke(token)}
              size="icon-sm"
              title={t("revoke")}
              type="button"
              variant="ghost"
            >
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        ))}
      </SettingsGroup>

      {error && !createOpen ? (
        <p className="select-text text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}

      <Dialog onOpenChange={setCreateOpen} open={createOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("create")}</DialogTitle>
            <DialogDescription>{t("createDescription")}</DialogDescription>
          </DialogHeader>
          {created ? (
            <div className="grid gap-3">
              <CopyField
                copyLabel={t("copyToken")}
                label={t("tokenLabel")}
                value={created}
              />
              <p className="text-muted-foreground text-sm">{t("tokenHint")}</p>
            </div>
          ) : (
            <div className="grid max-h-[60vh] gap-4 overflow-y-auto">
              <div className="grid gap-1.5">
                <Label htmlFor="app-token-name">{t("nameLabel")}</Label>
                <Input
                  id="app-token-name"
                  onChange={(event) => setName(event.target.value)}
                  placeholder={t("namePlaceholder")}
                  value={name}
                />
              </div>
              <Choices
                id="app-token-scope"
                label={remoteT("accessLevel")}
                onChange={setScope}
                options={SCOPE_CHOICES.map((choice) => ({
                  hint: remoteT(choice.hint),
                  label: remoteT(choice.label),
                  value: choice.value,
                }))}
                value={scope}
              />
              <Choices
                id="app-token-reach"
                label={t("reachLabel")}
                onChange={setReach}
                options={REACH_CHOICES.map((choice) => ({
                  hint: t(choice.hint),
                  label: t(choice.label),
                  value: choice.value,
                }))}
                value={reach}
              />
              <Choices
                id="app-token-ceiling"
                label={t("ceilingLabel")}
                onChange={setCeiling}
                options={CEILINGS.map((value) => ({
                  label: t(CEILING_LABELS[value]),
                  value,
                }))}
                value={ceiling}
              />
              <div className="grid gap-1.5">
                <Label htmlFor="app-token-origins">{t("originsLabel")}</Label>
                <Input
                  className="font-mono text-xs"
                  id="app-token-origins"
                  onChange={(event) => setOrigins(event.target.value)}
                  placeholder="https://app.example.com"
                  value={origins}
                />
                <p className="text-muted-foreground text-xs">
                  {t("originsHint")}
                </p>
              </div>
              {error ? (
                <p
                  className="select-text text-destructive text-sm"
                  role="alert"
                >
                  {error}
                </p>
              ) : null}
            </div>
          )}
          <DialogFooter>
            {created ? (
              <Button onClick={() => setCreateOpen(false)} type="button">
                {t("done")}
              </Button>
            ) : (
              <>
                <Button
                  onClick={() => setCreateOpen(false)}
                  type="button"
                  variant="ghost"
                >
                  {t("cancel")}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => void create()}
                  type="button"
                >
                  {t("createToken")}
                </Button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) setPendingRevoke(null);
        }}
        open={pendingRevoke !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("revokeTitle", { name: pendingRevoke?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("revokeDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => {
                if (pendingRevoke) void revoke(pendingRevoke);
                setPendingRevoke(null);
              }}
              variant="destructive"
            >
              {t("revoke")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
