/**
 * Settings > Connections > Remote access:
 *   1. Account sign-in (or account status + sign-out)
 *   2. One switch for this computer's outbound E2EE Dream Relay connection,
 *      with a 1-click "Open on Web" button
 *   3. Your other machines registered on the relay (auto-discovered, 1-click
 *      connect into the Machine Switcher)
 */

import { readRemoteAccess } from "@dream/protocol/remote-access-view.js";
import type { RemoteAccessStatus } from "@dream/protocol/types/remote-access.js";
import {
  Check,
  Copy,
  ExternalLink,
  Laptop,
  LogIn,
  LogOut,
  Monitor,
  Plug,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useCallback, useEffect, useState } from "react";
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
import { Badge } from "@/components/ui/badge";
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
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";
import { Switch } from "@/components/ui/switch";
import { apiClient } from "@/lib/api-client";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";
import type {
  RelayAccountState,
  RelayMachineInfo,
  SavedHostConnection,
} from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { SettingsGroup } from "./settings-shared";

const copyText = async (text: string) => {
  const desktop = getDesktopApi();
  if (desktop) return desktop.writeClipboardText(text);
  await navigator.clipboard.writeText(text);
  return true;
};

export type ScopeChoice = "view" | "operate" | "manage";

/** Access levels for Hub API App Tokens (app-tokens-section.tsx). */
export const SCOPE_CHOICES = [
  { value: "view", label: "scopeView", hint: "scopeViewHint" },
  { value: "operate", label: "scopeOperate", hint: "scopeOperateHint" },
  { value: "manage", label: "scopeManage", hint: "scopeManageHint" },
] as const satisfies readonly {
  value: ScopeChoice;
  label: string;
  hint: string;
}[];

/** A read-only value with a copy button (shared with app-tokens-section.tsx). */
export const CopyField = ({
  copyLabel,
  label,
  large = false,
  value,
}: {
  copyLabel: string;
  label: string;
  large?: boolean;
  value: string;
}) => {
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid gap-1.5">
      <Label>{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          aria-label={label}
          className={
            large
              ? "h-10 text-center font-mono text-lg tracking-widest"
              : "font-mono text-xs"
          }
          readOnly
          value={value}
        />
        <Button
          aria-label={copyLabel}
          onClick={() =>
            void copyText(value).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            })
          }
          size="icon-sm"
          title={copyLabel}
          type="button"
          variant="outline"
        >
          {copied ? (
            <Check className="size-3.5" />
          ) : (
            <Copy className="size-3.5" />
          )}
        </Button>
      </div>
    </div>
  );
};

export const RemoteAccessSection = () => {
  const t = useTranslations("remote");
  const sshT = useTranslations("sshHosts");
  const openExternalUrl = useIdeStore((s) => s.openExternalUrl);
  const hosts = useIdeStore((s) => s.hosts);
  const connectHost = useIdeStore((s) => s.connectHost);
  const disconnectHost = useIdeStore((s) => s.disconnectHost);
  const setActiveHostId = useIdeStore((s) => s.setActiveHostId);
  const setSettingsOpen = useIdeStore((s) => s.setSettingsOpen);

  const [account, setAccount] = useState<RelayAccountState | null>(null);
  const [status, setStatus] = useState<RemoteAccessStatus | null>(null);
  const [machines, setMachines] = useState<RelayMachineInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<RelayMachineInfo | null>(
    null,
  );

  const refreshAll = useCallback(async () => {
    const desktop = getDesktopApi();
    try {
      const [acct, remoteStatus] = await Promise.all([
        desktop?.relayGetAccount?.() ??
          Promise.resolve({ signedIn: false, relayUrl: "", user: null }),
        apiClient.remoteAccess({}).catch(() => null),
      ]);
      setAccount(acct);
      setStatus(remoteStatus);
      if (acct.signedIn && desktop?.relayListMachines) {
        const listed = await desktop.relayListMachines().catch(() => null);
        if (listed) setMachines(listed.machines);
      } else {
        setMachines([]);
      }
    } catch (reason) {
      setError(desktopErrorMessage(reason));
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    const timer = window.setInterval(() => void refreshAll(), 10_000);
    return () => window.clearInterval(timer);
  }, [refreshAll]);

  const run = async (work: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (reason) {
      setError(desktopErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const view = status ? readRemoteAccess(status) : null;
  const phase = view?.phase ?? null;
  const on = phase !== null && phase !== "off";
  const ready = phase === "ready";
  const webUrl = status?.webUrl ?? view?.address ?? null;
  const localMachineId = status?.machineId ?? null;

  const otherMachines = machines.filter((m) => m.id !== localMachineId);

  const connectRelayMachine = async (machine: RelayMachineInfo) => {
    if (!account?.relayUrl) return;
    const relayUrl = account.relayUrl;
    const state = useIdeStore.getState();
    const existing = state.hostConnections.find(
      (c) => c.hostId === machine.id || c.id === machine.id,
    );
    const relayRoute = {
      id: `relay:${machine.id}`,
      kind: "relay" as const,
      relayUrl,
      machineId: machine.id,
      publicKey: machine.publicKey,
      fingerprint: machine.fingerprint,
    };
    const nextConnection: SavedHostConnection = existing
      ? {
          ...existing,
          label: machine.name,
          fingerprint: existing.fingerprint ?? machine.fingerprint,
          routes: existing.routes.some((r) => r.id === relayRoute.id)
            ? existing.routes.map((r) =>
                r.id === relayRoute.id ? relayRoute : r,
              )
            : [...existing.routes, relayRoute],
        }
      : {
          version: 1,
          id: machine.id,
          hostId: machine.id,
          fingerprint: machine.fingerprint,
          label: machine.name,
          routes: [relayRoute],
          verifiedAt: new Date().toISOString(),
        };
    useIdeStore.setState((current) => ({
      hostConnections: [
        ...current.hostConnections.filter((c) => c.id !== nextConnection.id),
        nextConnection,
      ],
    }));
    const ok = await connectHost(nextConnection.id);
    if (ok) {
      setActiveHostId(nextConnection.id);
      setSettingsOpen(false);
    }
  };

  if (!account) {
    return (
      <div className="flex items-center gap-2 py-4 text-muted-foreground text-sm">
        <Spinner className="size-4" />
        <span>{t("statusChecking")}</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {!account.signedIn ? (
        <SettingsGroup>
          <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-4">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                <ShieldCheck className="size-4 text-foreground" />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="font-medium text-sm">
                  {t("relayConnectTitle")}
                </div>
                <p className="text-muted-foreground text-xs">
                  {t("relayE2eeHint")}
                </p>
              </div>
            </div>
            <Button
              disabled={busy}
              onClick={() => setLoginOpen(true)}
              size="sm"
              type="button"
            >
              <LogIn className="size-4" />
              {t("signIn")}
            </Button>
          </div>
        </SettingsGroup>
      ) : (
        <>
          <SettingsGroup>
            <div className="flex items-center gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium text-sm">
                  {account.user?.name || account.user?.email}
                </div>
                <div className="truncate text-muted-foreground text-xs">
                  {account.user?.email} ·{" "}
                  <span className="font-mono">{account.relayUrl}</span>
                </div>
              </div>
              <Button
                aria-label={t("checkAgain")}
                disabled={busy}
                onClick={() => void run(refreshAll)}
                size="icon-sm"
                title={t("checkAgain")}
                type="button"
                variant="ghost"
              >
                <RefreshCw className="size-3.5" />
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    await getDesktopApi()?.relayLogout?.();
                    await refreshAll();
                  })
                }
                size="sm"
                type="button"
                variant="outline"
              >
                <LogOut className="size-3.5" />
                {t("signOut")}
              </Button>
            </div>

            <div className="flex items-center gap-3 px-4 py-3">
              <Laptop className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-sm">
                    {t("accessToggle")}
                  </span>
                  {phase === null ? (
                    <Spinner className="size-3" />
                  ) : phase === "off" ? (
                    <span className="text-muted-foreground text-xs">
                      {t("statusOff")}
                    </span>
                  ) : phase === "ready" ? (
                    <Badge className="gap-1.5" variant="outline">
                      <StatusDot color="green" pulse={false} />
                      {t("statusReady")}
                    </Badge>
                  ) : phase === "checking" ? (
                    <Badge className="gap-1.5" variant="outline">
                      <StatusDot color="amber" pulse />
                      {t("statusChecking")}
                    </Badge>
                  ) : (
                    <Badge className="gap-1.5" variant="outline">
                      <StatusDot color="red" pulse={false} />
                      {t("statusNotReady")}
                    </Badge>
                  )}
                </div>
                <p className="mt-0.5 text-muted-foreground text-xs">
                  {t("relayThisComputerHint")}
                </p>
              </div>
              <Switch
                aria-label={t("accessToggle")}
                checked={on}
                disabled={busy}
                onCheckedChange={(checked) => {
                  void run(async () => {
                    const desktop = getDesktopApi();
                    if (checked) {
                      const next = await desktop?.relayEnableThisMachine?.({});
                      if (next) setStatus(next);
                    } else {
                      const next = await desktop?.relayDisableThisMachine?.();
                      if (next) setStatus(next);
                    }
                    await refreshAll();
                  });
                }}
              />
            </div>

            {ready && webUrl ? (
              <div className="flex flex-wrap items-center gap-2 px-4 py-3">
                <span className="min-w-0 flex-1 select-text truncate font-mono text-muted-foreground text-xs">
                  {webUrl}
                </span>
                <Button
                  aria-label={t("copyAddress")}
                  onClick={() => {
                    void copyText(webUrl).then(() => {
                      setCopiedUrl(true);
                      window.setTimeout(() => setCopiedUrl(false), 1500);
                    });
                  }}
                  size="icon-sm"
                  title={t("copyAddress")}
                  type="button"
                  variant="ghost"
                >
                  {copiedUrl ? (
                    <Check className="size-3.5" />
                  ) : (
                    <Copy className="size-3.5" />
                  )}
                </Button>
                <Button
                  onClick={() => openExternalUrl(webUrl)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <ExternalLink className="size-3.5" />
                  {t("openOnWeb")}
                </Button>
              </div>
            ) : null}

            {status?.problem ? (
              <div className="px-4 py-3">
                <p
                  className="select-text break-words text-destructive text-sm"
                  role="alert"
                >
                  {status.problem.message}
                </p>
              </div>
            ) : null}
          </SettingsGroup>

          <div className="space-y-3">
            <div className="space-y-1">
              <h4 className="font-medium text-sm">{t("yourMachines")}</h4>
              <p className="text-muted-foreground text-xs">
                {t("yourMachinesHint")}
              </p>
            </div>
            <SettingsGroup>
              {otherMachines.length === 0 ? (
                <p className="px-4 py-6 text-center text-muted-foreground text-sm">
                  {t("noOtherMachines")}
                </p>
              ) : (
                otherMachines.map((machine) => {
                  const runtime = hosts[machine.id];
                  const state = runtime?.state ?? "idle";
                  const live =
                    state === "connected" || state === "reconnecting";
                  const connecting = state === "connecting";
                  return (
                    <div
                      className="flex items-center gap-3 px-4 py-3"
                      key={machine.id}
                    >
                      <span className="relative flex shrink-0 items-center">
                        <Monitor className="size-4 text-muted-foreground" />
                        <StatusDot
                          className="-right-0.5 -bottom-0.5 absolute size-1.5"
                          color={machine.online ? "green" : "neutral"}
                          pulse={false}
                        />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium text-sm">
                          {machine.name}
                        </div>
                        <div className="text-muted-foreground text-xs">
                          {machine.online
                            ? t("machineOnline")
                            : t("machineOffline")}{" "}
                          · {machine.platform}
                        </div>
                      </div>
                      <Button
                        disabled={
                          busy || connecting || (!live && !machine.online)
                        }
                        onClick={() =>
                          void run(() =>
                            live
                              ? disconnectHost(machine.id)
                              : connectRelayMachine(machine),
                          )
                        }
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {connecting ? (
                          <Spinner className="size-3.5" />
                        ) : live ? (
                          <Plug className="size-3.5" />
                        ) : (
                          <PlugZap className="size-3.5" />
                        )}
                        {connecting
                          ? sshT("stateConnecting")
                          : live
                            ? sshT("disconnect")
                            : sshT("connect")}
                      </Button>
                      <Button
                        aria-label={sshT("remove")}
                        disabled={busy}
                        onClick={() => setPendingDelete(machine)}
                        size="icon-sm"
                        title={sshT("remove")}
                        type="button"
                        variant="ghost"
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </div>
                  );
                })
              )}
            </SettingsGroup>
          </div>
        </>
      )}

      {error ? (
        <p
          className="select-text break-words text-destructive text-sm"
          role="alert"
        >
          {error}
        </p>
      ) : null}

      {loginOpen ? (
        <RelayLoginDialog
          defaultRelayUrl={account.relayUrl}
          onClose={() => setLoginOpen(false)}
          onSignedIn={async () => {
            setLoginOpen(false);
            await run(async () => {
              await getDesktopApi()?.relayEnableThisMachine?.({});
              await refreshAll();
            });
          }}
        />
      ) : null}

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        open={pendingDelete !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {sshT("removeTitle", { name: pendingDelete?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("removeMachineDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => {
                const target = pendingDelete;
                setPendingDelete(null);
                if (!target) return;
                void run(async () => {
                  await getDesktopApi()?.relayDeleteMachine?.(target.id);
                  await disconnectHost(target.id);
                  await refreshAll();
                });
              }}
              variant="destructive"
            >
              {sshT("remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};

const RelayLoginDialog = ({
  defaultRelayUrl,
  onClose,
  onSignedIn,
}: {
  defaultRelayUrl: string;
  onClose: () => void;
  onSignedIn: () => Promise<void>;
}) => {
  const t = useTranslations("remote");
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [relayUrl, setRelayUrl] = useState(defaultRelayUrl);
  const [showServer, setShowServer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password || busy) return;
    setError(null);
    setBusy(true);
    try {
      await getDesktopApi()?.relayLogin?.({
        relayUrl: relayUrl.trim() || undefined,
        email: email.trim(),
        password,
        mode,
        name: mode === "register" ? name.trim() || undefined : undefined,
      });
      await onSignedIn();
    } catch (reason) {
      setError(desktopErrorMessage(reason));
      setBusy(false);
    }
  };

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      open
    >
      <DialogContent className="sm:max-w-md">
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>
              {mode === "login" ? t("signInTitle") : t("createAccountTitle")}
            </DialogTitle>
            <DialogDescription>{t("relayE2eeHint")}</DialogDescription>
          </DialogHeader>

          {mode === "register" ? (
            <div className="grid gap-1.5">
              <Label htmlFor="desktop-relay-name">{t("nameLabel")}</Label>
              <Input
                disabled={busy}
                id="desktop-relay-name"
                onChange={(e) => setName(e.target.value)}
                placeholder="Alex"
                value={name}
              />
            </div>
          ) : null}

          <div className="grid gap-1.5">
            <Label htmlFor="desktop-relay-email">{t("emailLabel")}</Label>
            <Input
              autoFocus
              disabled={busy}
              id="desktop-relay-email"
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              type="email"
              value={email}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="desktop-relay-password">{t("passwordLabel")}</Label>
            <Input
              disabled={busy}
              id="desktop-relay-password"
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              value={password}
            />
          </div>

          {showServer ? (
            <div className="grid gap-1.5">
              <Label htmlFor="desktop-relay-url">{t("relayServerLabel")}</Label>
              <Input
                className="font-mono text-xs"
                disabled={busy}
                id="desktop-relay-url"
                onChange={(e) => setRelayUrl(e.target.value)}
                placeholder="https://app.dreamide.dev"
                spellCheck={false}
                value={relayUrl}
              />
            </div>
          ) : (
            <button
              className="w-fit text-muted-foreground text-xs hover:text-foreground"
              onClick={() => setShowServer(true)}
              type="button"
            >
              {t("customRelayServer")}
            </button>
          )}

          {error ? (
            <p
              className="select-text break-words text-destructive text-sm"
              role="alert"
            >
              {error}
            </p>
          ) : null}

          <DialogFooter className="sm:justify-between">
            <button
              className="text-muted-foreground text-xs hover:text-foreground"
              disabled={busy}
              onClick={() => {
                setError(null);
                setMode(mode === "login" ? "register" : "login");
              }}
              type="button"
            >
              {mode === "login" ? t("switchToRegister") : t("switchToLogin")}
            </button>
            <div className="flex gap-2">
              <Button
                disabled={busy}
                onClick={onClose}
                type="button"
                variant="ghost"
              >
                {t("cancel")}
              </Button>
              <Button
                disabled={busy || !email.trim() || !password}
                type="submit"
              >
                {busy ? (
                  <>
                    <Spinner className="size-3.5" />
                    {t("signingIn")}
                  </>
                ) : mode === "login" ? (
                  t("signIn")
                ) : (
                  t("createAccount")
                )}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
