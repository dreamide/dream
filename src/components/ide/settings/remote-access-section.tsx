/**
 * Settings > Connections > Remote access:
 *   1. Optional self-hosted relay connection (Relay URL + API key)
 *   2. One switch for this computer's outbound E2EE relay connection, with
 *      a copyable URL and 1-click "Open on web" button
 *   3. Other hosts connected to the same relay (auto-discovered, 1-click
 *      connect into the Machine Switcher)
 */

import { readRemoteAccess } from "@dream/protocol/remote-access-view.js";
import type { RemoteAccessStatus } from "@dream/protocol/types/remote-access.js";
import {
  Check,
  Copy,
  ExternalLink,
  Laptop,
  Monitor,
  Pencil,
  PlugZap,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  Unplug,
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
import type { RelayConfigState, RelayMachineInfo } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import {
  INITIAL_RELAY_SNAPSHOT,
  type RelayHostsSnapshot,
} from "../ssh/unlisted-host-connections";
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

export const RemoteAccessSection = ({
  onRelaySnapshot,
}: {
  onRelaySnapshot?: (snapshot: RelayHostsSnapshot) => void;
} = {}) => {
  const t = useTranslations("remote");
  const sshT = useTranslations("sshHosts");
  const openExternalUrl = useIdeStore((s) => s.openExternalUrl);
  const hosts = useIdeStore((s) => s.hosts);
  const hostConnections = useIdeStore((s) => s.hostConnections);
  const connectHost = useIdeStore((s) => s.connectHost);
  const disconnectHost = useIdeStore((s) => s.disconnectHost);
  const upsertRelayHost = useIdeStore((s) => s.upsertRelayHost);
  const renameHostConnection = useIdeStore((s) => s.renameHostConnection);
  const removeRelayHost = useIdeStore((s) => s.removeRelayHost);
  const setActiveHostId = useIdeStore((s) => s.setActiveHostId);
  const setSettingsOpen = useIdeStore((s) => s.setSettingsOpen);

  const [config, setConfig] = useState<RelayConfigState | null>(null);
  const [status, setStatus] = useState<RemoteAccessStatus | null>(null);
  const [machines, setMachines] = useState<RelayMachineInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [editing, setEditing] = useState<RelayMachineInfo | null>(null);
  const [draftName, setDraftName] = useState("");
  const [pendingDelete, setPendingDelete] = useState<RelayMachineInfo | null>(
    null,
  );

  const refreshAll = useCallback(async () => {
    const desktop = getDesktopApi();
    try {
      const [cfg, remoteStatus] = await Promise.all([
        desktop?.relayGetConfig?.() ??
          Promise.resolve({ configured: false, relayUrl: "" }),
        apiClient.remoteAccess({}).catch(() => null),
      ]);
      setConfig(cfg);
      setStatus(remoteStatus);
      if (cfg.configured && desktop?.relayListMachines) {
        const listed = await desktop.relayListMachines();
        setMachines(listed.machines);
      } else {
        setMachines([]);
      }
      setRefreshError(null);
    } catch (reason) {
      setMachines([]);
      setRefreshError(desktopErrorMessage(reason));
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    const timer = window.setInterval(() => void refreshAll(), 10_000);
    return () => window.clearInterval(timer);
  }, [refreshAll]);

  const run = async (work: () => Promise<void>) => {
    setActionError(null);
    setBusy(true);
    try {
      await work();
    } catch (reason) {
      setActionError(desktopErrorMessage(reason));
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
  const displayedError = actionError ?? refreshError;

  const localMachine = machines.find((m) => m.id === localMachineId);
  const otherMachines = machines.filter((m) => m.id !== localMachineId);

  useEffect(() => {
    if (!onRelaySnapshot) return;
    if (!config) {
      onRelaySnapshot(INITIAL_RELAY_SNAPSHOT);
      return;
    }
    onRelaySnapshot({
      loaded: true,
      relayUrl: config.configured ? config.relayUrl : null,
      machineIds: config.configured
        ? machines
            .filter((machine) => machine.id !== localMachineId)
            .map((machine) => machine.id)
        : [],
    });
  }, [config, localMachineId, machines, onRelaySnapshot]);

  const renameButton = (machine: RelayMachineInfo) => (
    <Button
      aria-label={t("renameMachine", { name: machine.name })}
      disabled={busy}
      onClick={() => {
        setActionError(null);
        setDraftName(machine.name);
        setEditing(machine);
      }}
      size="icon-sm"
      title={t("renameMachine", { name: machine.name })}
      type="button"
      variant="ghost"
    >
      <Pencil className="size-3.5" />
    </Button>
  );

  const saveName = (event: FormEvent) => {
    event.preventDefault();
    const name = draftName.trim();
    const desktop = getDesktopApi();
    if (!editing || !name || busy || !desktop?.relayRenameMachine) return;
    const target = editing;
    const rename = desktop.relayRenameMachine;
    void run(async () => {
      const updated = await rename(target.id, name);
      setMachines((current) =>
        current.map((m) => (m.id === updated.id ? updated : m)),
      );
      setEditing(null);
      const saved = hostConnections.find((connection) =>
        connection.routes.some(
          (route) =>
            route.kind === "relay" &&
            route.machineId === target.id &&
            route.relayUrl === config?.relayUrl,
        ),
      );
      if (saved && saved.label === target.name) {
        renameHostConnection(saved.id, updated.name);
      }
    });
  };

  const connectRelayMachine = async (machine: RelayMachineInfo) => {
    if (!config?.relayUrl) return;
    const connectionId = upsertRelayHost(machine, config.relayUrl);
    const ok = await connectHost(connectionId);
    if (ok) {
      setActiveHostId(connectionId);
      setSettingsOpen(false);
    }
  };

  if (!config) {
    return (
      <div className="flex items-center gap-2 py-4 text-muted-foreground text-sm">
        <Spinner className="size-4" />
        <span>{t("statusChecking")}</span>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {!config.configured ? (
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
              onClick={() => setConnectOpen(true)}
              size="sm"
              type="button"
            >
              <PlugZap className="size-3.5" />
              {t("relayConnectAction")}
            </Button>
          </div>
        </SettingsGroup>
      ) : (
        <>
          <SettingsGroup>
            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
              <Server className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1 basis-48">
                <div className="font-medium text-sm">
                  {t("relayServerTitle")}
                </div>
                <div className="truncate font-mono text-muted-foreground text-xs">
                  {config.relayUrl}
                </div>
              </div>
              <div className="flex items-center gap-2">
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
                  onClick={() => setConnectOpen(true)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Pencil className="size-3.5" />
                  {t("change")}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await getDesktopApi()?.relayDisconnect?.();
                      await refreshAll();
                    })
                  }
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Unplug className="size-3.5" />
                  {t("disconnectRelay")}
                </Button>
              </div>
            </div>

            <div className="flex items-center gap-3 px-4 py-3">
              <Laptop className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-sm">
                    {t("shareThisComputer")}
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
                {localMachine && (
                  <div className="flex items-center gap-1 text-sm">
                    <span className="truncate">{localMachine.name}</span>
                    {renameButton(localMachine)}
                  </div>
                )}
                <p className="mt-0.5 text-muted-foreground text-xs">
                  {t("relayThisComputerHint")}
                </p>
              </div>
              <Switch
                aria-label={t("shareThisComputer")}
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
                <span className="min-w-0 flex-1 basis-48 select-text truncate font-mono text-muted-foreground text-xs">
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
                  const connectionId =
                    hostConnections.find(
                      (c) => c.hostId === machine.id || c.id === machine.id,
                    )?.id ?? machine.id;
                  const runtime = hosts[connectionId];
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
                        {runtime?.error ? (
                          <div
                            className="mt-1 select-text whitespace-pre-wrap break-words text-destructive text-xs"
                            role="alert"
                          >
                            {runtime.error}
                          </div>
                        ) : null}
                      </div>
                      <Button
                        aria-busy={connecting}
                        disabled={
                          busy || connecting || (!live && !machine.online)
                        }
                        onClick={() =>
                          void run(() =>
                            live
                              ? disconnectHost(connectionId)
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
                          <Unplug className="size-3.5" />
                        ) : (
                          <PlugZap className="size-3.5" />
                        )}
                        {connecting
                          ? sshT("stateConnecting")
                          : live
                            ? sshT("disconnect")
                            : sshT("connect")}
                      </Button>
                      {renameButton(machine)}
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

      {displayedError && !editing ? (
        <p
          className="select-text break-words text-destructive text-sm"
          role="alert"
        >
          {displayedError}
        </p>
      ) : null}

      {editing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) {
              setActionError(null);
              setEditing(null);
            }
          }}
        >
          <DialogContent className="sm:max-w-md">
            <form className="grid gap-4" onSubmit={saveName}>
              <DialogHeader>
                <DialogTitle className="break-words">
                  {t("renameMachine", { name: editing.name })}
                </DialogTitle>
                <DialogDescription>{t("renameMachineHint")}</DialogDescription>
              </DialogHeader>
              <div className="grid gap-1.5">
                <Label htmlFor="relay-machine-name">
                  {t("deviceNameLabel")}
                </Label>
                <Input
                  autoFocus
                  disabled={busy}
                  id="relay-machine-name"
                  maxLength={80}
                  onChange={(e) => setDraftName(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  value={draftName}
                />
              </div>
              {actionError && (
                <p
                  className="break-words text-destructive text-sm"
                  role="alert"
                >
                  {actionError}
                </p>
              )}
              <DialogFooter>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setActionError(null);
                    setEditing(null);
                  }}
                  type="button"
                  variant="ghost"
                >
                  {t("cancel")}
                </Button>
                <Button
                  disabled={
                    busy ||
                    !draftName.trim() ||
                    draftName.trim() === editing.name
                  }
                  type="submit"
                >
                  {busy && <Spinner className="size-3.5" />}
                  {t("save")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {connectOpen ? (
        <RelayConnectDialog
          defaultRelayUrl={config.relayUrl}
          isChange={config.configured}
          onClose={() => setConnectOpen(false)}
          onConnected={async () => {
            const wasConfigured = config.configured;
            setConnectOpen(false);
            await run(async () => {
              const freshStatus = await apiClient
                .remoteAccess({})
                .catch(() => null);
              const freshPhase = freshStatus
                ? readRemoteAccess(freshStatus).phase
                : null;
              const currentlyOn = freshPhase !== null && freshPhase !== "off";
              if (!wasConfigured || currentlyOn) {
                await getDesktopApi()?.relayEnableThisMachine?.({});
              }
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
                  await removeRelayHost(target.id);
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

const RelayConnectDialog = ({
  defaultRelayUrl,
  isChange,
  onClose,
  onConnected,
}: {
  defaultRelayUrl: string;
  isChange: boolean;
  onClose: () => void;
  onConnected: () => Promise<void>;
}) => {
  const t = useTranslations("remote");
  const [relayUrl, setRelayUrl] = useState(defaultRelayUrl);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!relayUrl.trim() || !apiKey.trim() || busy) return;
    setError(null);
    setBusy(true);
    try {
      await getDesktopApi()?.relayConnect?.({
        relayUrl: relayUrl.trim(),
        apiKey: apiKey.trim(),
      });
      await onConnected();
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
              {isChange ? t("relayChangeTitle") : t("relayConnectTitle")}
            </DialogTitle>
            <DialogDescription>
              {isChange
                ? t("relayChangeDescription")
                : t("relayConnectDescription")}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-1.5">
            <Label htmlFor="desktop-relay-url">{t("relayServerLabel")}</Label>
            <Input
              autoFocus
              className="font-mono text-xs"
              disabled={busy}
              id="desktop-relay-url"
              onChange={(e) => setRelayUrl(e.target.value)}
              placeholder="https://relay.example.com"
              spellCheck={false}
              value={relayUrl}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="desktop-relay-key">{t("relayKeyLabel")}</Label>
            <Input
              autoComplete="new-password"
              className="font-mono text-xs"
              disabled={busy}
              id="desktop-relay-key"
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={t("relayKeyPlaceholder")}
              spellCheck={false}
              type="password"
              value={apiKey}
            />
          </div>

          {error ? (
            <p
              className="select-text break-words text-destructive text-sm"
              role="alert"
            >
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              disabled={busy}
              onClick={onClose}
              type="button"
              variant="ghost"
            >
              {t("cancel")}
            </Button>
            <Button
              disabled={busy || !relayUrl.trim() || !apiKey.trim()}
              type="submit"
            >
              {busy ? (
                <>
                  <Spinner className="size-3.5" />
                  {t("relayConnecting")}
                </>
              ) : isChange ? (
                t("relaySaveAction")
              ) : (
                t("relayConnectAction")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
