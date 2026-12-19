/** Desktop Connections settings: version banner, unified Hosts list, and client relay sign-in. */

import { sshHostOf } from "@dream/desktop-shared/routes-to-dial.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import {
  Ellipsis,
  ExternalLink,
  Laptop,
  Pencil,
  Plug,
  PlugZap,
  Plus,
  RefreshCw,
  Server,
  Trash2,
  Unplug,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type FormEvent,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot, type StatusDotColor } from "@/components/ui/status-dot";
import { hostFetch } from "@/lib/connections/host-endpoint";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type {
  HostConnectionState,
  HostRoute,
  RelayMachineInfo,
  SshHostConfig,
} from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import { useIdeStore } from "../ide-store";
import {
  createConnectionsSettingsController,
  type PendingRouteRemoval,
  projectSettingsHostRows,
} from "../ssh/connections-settings-controller";
import {
  EMPTY_HOST_FORM,
  SshHostDialog,
  useAddSshHost,
  useHostStateLabel,
} from "../ssh/ssh-hosts-settings-section";
import { SettingsGroup, SettingsSectionHeader } from "./settings-shared";

const STATE_DOTS: Record<
  HostConnectionState,
  { color: StatusDotColor; pulse: boolean }
> = {
  connected: { color: "green", pulse: false },
  connecting: { color: "amber", pulse: true },
  disconnected: { color: "neutral", pulse: false },
  failed: { color: "red", pulse: false },
  idle: { color: "neutral", pulse: false },
  reconnecting: { color: "amber", pulse: true },
};

/** -1, 0 or 1 as version `a` is older, the same as or newer than `b`. */
const compareVersions = (a: string, b: string) => {
  const parts = (value: string) =>
    value
      .split(/[.+-]/)
      .slice(0, 3)
      .map((part) => Number.parseInt(part, 10) || 0);
  const [left, right] = [parts(a), parts(b)];
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index])
      return left[index] < right[index] ? -1 : 1;
  }
  return 0;
};

/** This computer's host's version, from its host-info; null until known. */
const useHostVersion = () => {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void hostFetch(LOCAL_HOST_ID, HOST_ROUTES.hostInfo.path)
      .then((response) => (response.ok ? response.json() : null))
      .then((info: { version?: unknown } | null) => {
        if (!cancelled && typeof info?.version === "string")
          setVersion(info.version);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  return version;
};

export function ConnectionsSettings({ appVersion }: { appVersion: string }) {
  const sharingT = useTranslations("sharing");
  const t = useTranslations("connections");
  const sshT = useTranslations("sshHosts");
  const remoteT = useTranslations("remote");
  const hostVersion = useHostVersion();
  const relation =
    hostVersion && appVersion ? compareVersions(hostVersion, appVersion) : 0;

  const local = useConnectionState(LOCAL_HOST_ID);
  const localReady = local.status === "ready";
  const hostConnections = useIdeStore((s) => s.hostConnections);
  const sshHosts = useIdeStore((s) => s.settings.sshHosts);
  const hosts = useIdeStore((s) => s.hosts);
  const stateLabel = useHostStateLabel();
  const addSshHost = useAddSshHost();

  const controller = useMemo(
    () =>
      createConnectionsSettingsController({
        getDesktop: getDesktopApi,
        store: useIdeStore,
      }),
    [],
  );
  const view = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  useEffect(() => {
    void controller.refresh();
    const timer = window.setInterval(() => void controller.refresh(), 10_000);
    return () => window.clearInterval(timer);
  }, [controller]);

  const [sshForm, setSshForm] = useState<{ edit?: SshHostConfig } | null>(null);
  const [pendingRemove, setPendingRemove] =
    useState<PendingRouteRemoval | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [editing, setEditing] = useState<RelayMachineInfo | null>(null);
  const [draftName, setDraftName] = useState("");
  const [pendingDelete, setPendingDelete] = useState<RelayMachineInfo | null>(
    null,
  );

  const relayUrl = view.config?.configured ? view.config.relayUrl : null;
  const rows = projectSettingsHostRows({
    connections: hostConnections,
    hosts,
    loading: view.loading,
    machines: view.machines,
    relayUrl,
    sshHosts,
  });
  const displayedError = view.actionError ?? view.refreshError;

  const saveMachineName = (event: FormEvent) => {
    event.preventDefault();
    if (!editing) return;
    void controller.renameRelayMachine(editing, draftName).then((ok) => {
      if (ok) setEditing(null);
    });
  };

  return (
    <div className="space-y-6">
      {relation === 0 ? null : (
        <p className="rounded-md border border-warning-border bg-warning-surface px-3 py-2 text-sm text-warning-foreground">
          {sharingT(relation < 0 ? "hostOlder" : "hostNewer", {
            appVersion,
            version: hostVersion ?? "",
          })}
        </p>
      )}

      <div className="space-y-4">
        <SettingsSectionHeader
          title={t("hosts")}
          description={t("description")}
        >
          {view.config && !view.config.configured && (
            <Button
              size="sm"
              type="button"
              variant="outline"
              onClick={() => setConnectOpen(true)}
              disabled={view.busy}
            >
              <PlugZap />
              {remoteT("relayConnectAction")}
            </Button>
          )}
          <Button
            disabled={view.busy}
            onClick={() => setSshForm({})}
            size="sm"
            type="button"
          >
            <Plus className="size-4" />
            {sshT("add")}
          </Button>
        </SettingsSectionHeader>

        <SettingsGroup>
          <div className="flex flex-wrap items-center gap-3 px-4 py-3">
            <Laptop className="size-4 shrink-0 text-muted-foreground" />
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <span className="font-medium text-sm">
                {sshT("localMachine")}
              </span>
              <Badge variant="outline" className="gap-1.5">
                <StatusDot
                  color={localReady ? "green" : "neutral"}
                  pulse={local.status === "connecting"}
                />
                {localReady
                  ? t("ready")
                  : local.status === "connecting"
                    ? t("connecting")
                    : remoteT("machineOffline")}
              </Badge>
            </div>
            {getDesktopApi()?.hostMode === "detached" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  window.open("dream://host-manager", "_blank", "noopener")
                }
              >
                {t("manageLocal")}
                <ExternalLink className="size-3.5" />
              </Button>
            )}
          </div>

          {rows.map((row) => {
            const dot = STATE_DOTS[row.state];
            const activeMethod =
              row.activeRouteKind === "relay"
                ? t("relay")
                : row.activeRouteKind?.toUpperCase();
            const methods = [
              row.hasSsh && "SSH",
              row.hasHttps && "HTTPS",
              row.machine
                ? `${t("relay")} (${remoteT(row.machine.online ? "machineOnline" : "machineOffline")})`
                : row.hasSavedRelay && t("relay"),
            ].filter(Boolean);

            return (
              <div
                className="flex flex-wrap items-center gap-3 px-4 py-3"
                key={row.id}
              >
                <Server className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1 basis-44 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="truncate font-medium text-sm"
                      title={row.label}
                    >
                      {row.label}
                    </span>
                    <Badge className="shrink-0 gap-1.5" variant="outline">
                      <StatusDot color={dot.color} pulse={dot.pulse} />
                      {stateLabel(row.state)}
                      {activeMethod &&
                        methods.length > 1 &&
                        ` · ${activeMethod}`}
                    </Badge>
                  </div>
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
                    <span className="font-medium">{methods.join(" · ")}</span>
                    {row.detail && row.detail !== row.label && (
                      <span className="truncate font-mono" title={row.detail}>
                        {row.detail}
                      </span>
                    )}
                  </div>
                  {row.error && (
                    <div
                      className="select-text whitespace-pre-wrap break-words text-destructive text-xs"
                      role="alert"
                    >
                      {row.error}
                    </div>
                  )}
                </div>
                <div className="ml-auto flex items-center gap-2">
                  <Button
                    aria-busy={row.connecting}
                    disabled={
                      view.busy ||
                      row.connecting ||
                      (!row.live && !row.canConnect)
                    }
                    onClick={() => void controller.toggleConnection(row)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {row.connecting ? (
                      <Spinner className="size-3.5" />
                    ) : row.live ? (
                      <Plug className="size-3.5" />
                    ) : (
                      <PlugZap className="size-3.5" />
                    )}
                    {row.connecting
                      ? sshT("stateConnecting")
                      : row.live
                        ? sshT("disconnect")
                        : sshT("connect")}
                  </Button>
                  <HostRouteMenu
                    id={row.id}
                    label={row.label}
                    routes={row.routes}
                    machine={row.machine}
                    busy={view.busy}
                    onEditSsh={(edit) => setSshForm({ edit })}
                    onRemoveRoute={setPendingRemove}
                    onRenameMachine={(machine) => {
                      controller.clearActionError();
                      setDraftName(machine.name);
                      setEditing(machine);
                    }}
                    onRemoveMachine={setPendingDelete}
                  />
                </div>
              </div>
            );
          })}
        </SettingsGroup>
      </div>

      <div className="space-y-4">
        {view.config?.configured && (
          <SettingsGroup>
            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
              <Server className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1 basis-48">
                <div className="font-medium text-sm">
                  {remoteT("relayServerTitle")}
                </div>
                <div className="truncate font-mono text-muted-foreground text-xs">
                  {view.config.relayUrl}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  aria-label={remoteT("checkAgain")}
                  disabled={view.busy}
                  onClick={() => void controller.refreshWithBusy()}
                  size="icon-sm"
                  title={remoteT("checkAgain")}
                  type="button"
                  variant="ghost"
                >
                  <RefreshCw className="size-3.5" />
                </Button>
                <Button
                  disabled={view.busy}
                  onClick={() => setConnectOpen(true)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Pencil className="size-3.5" />
                  {remoteT("change")}
                </Button>
                <Button
                  disabled={view.busy}
                  onClick={() => void controller.disconnectRelay()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Unplug className="size-3.5" />
                  {remoteT("disconnectRelay")}
                </Button>
              </div>
            </div>
          </SettingsGroup>
        )}

        {displayedError && !editing ? (
          <p
            className="select-text break-words text-destructive text-sm"
            role="alert"
          >
            {displayedError}
          </p>
        ) : null}
      </div>

      {sshForm && (
        <SshHostDialog
          initial={sshForm.edit ?? EMPTY_HOST_FORM}
          isNew={!sshForm.edit}
          onCancel={() => setSshForm(null)}
          onSave={(values) => {
            const editingId = sshForm.edit?.id;
            setSshForm(null);
            void controller.saveSshHost(values, addSshHost, editingId);
          }}
        />
      )}

      <ConfirmationDialog
        onOpenChange={(open) => {
          if (!open) setPendingRemove(null);
        }}
        open={Boolean(pendingRemove)}
        title={sshT("removeTitle", { name: pendingRemove?.label ?? "" })}
        description={
          pendingRemove?.routeOnly
            ? t("removeRouteHint")
            : sshT("removeDescription")
        }
        cancelLabel={sshT("cancel")}
        confirmLabel={sshT("remove")}
        variant="destructive"
        onConfirm={() => {
          if (pendingRemove) void controller.removeRouteOrHost(pendingRemove);
          setPendingRemove(null);
        }}
      />

      {editing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !view.busy) {
              controller.clearActionError();
              setEditing(null);
            }
          }}
        >
          <DialogContent className="sm:max-w-md">
            <form className="grid gap-4" onSubmit={saveMachineName}>
              <DialogHeader>
                <DialogTitle className="break-words">
                  {remoteT("renameMachine", { name: editing.name })}
                </DialogTitle>
                <DialogDescription>
                  {remoteT("renameMachineHint")}
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-1.5">
                <Label htmlFor="relay-machine-name">
                  {remoteT("deviceNameLabel")}
                </Label>
                <Input
                  autoFocus
                  disabled={view.busy}
                  id="relay-machine-name"
                  maxLength={80}
                  onChange={(e) => setDraftName(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  value={draftName}
                />
              </div>
              {view.actionError && (
                <p
                  className="break-words text-destructive text-sm"
                  role="alert"
                >
                  {view.actionError}
                </p>
              )}
              <DialogFooter>
                <Button
                  disabled={view.busy}
                  onClick={() => {
                    controller.clearActionError();
                    setEditing(null);
                  }}
                  type="button"
                  variant="ghost"
                >
                  {remoteT("cancel")}
                </Button>
                <Button
                  disabled={
                    view.busy ||
                    !draftName.trim() ||
                    draftName.trim() === editing.name
                  }
                  type="submit"
                >
                  {view.busy && <Spinner className="size-3.5" />}
                  {remoteT("save")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {connectOpen && view.config ? (
        <RelayConnectDialog
          defaultRelayUrl={view.config.relayUrl}
          isChange={view.config.configured}
          onClose={() => setConnectOpen(false)}
          onSubmit={async (params) => {
            await controller.connectRelay(params);
            setConnectOpen(false);
          }}
        />
      ) : null}

      <ConfirmationDialog
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        open={pendingDelete !== null}
        title={sshT("removeTitle", { name: pendingDelete?.name ?? "" })}
        description={remoteT("removeMachineDescription")}
        cancelLabel={remoteT("cancel")}
        confirmLabel={sshT("remove")}
        disabled={view.busy}
        variant="destructive"
        onConfirm={() => {
          const target = pendingDelete;
          setPendingDelete(null);
          if (target) void controller.deleteRelayMachine(target);
        }}
      />
    </div>
  );
}

function HostRouteMenu({
  id,
  label,
  routes,
  machine,
  busy,
  onEditSsh,
  onRemoveRoute,
  onRenameMachine,
  onRemoveMachine,
}: {
  id: string;
  label: string;
  routes: HostRoute[];
  machine?: RelayMachineInfo;
  busy: boolean;
  onEditSsh: (ssh: SshHostConfig) => void;
  onRemoveRoute: (target: PendingRouteRemoval) => void;
  onRenameMachine: (machine: RelayMachineInfo) => void;
  onRemoveMachine: (machine: RelayMachineInfo) => void;
}) {
  const sshHosts = useIdeStore((state) => state.settings.sshHosts);
  const t = useTranslations("connections");
  const sshT = useTranslations("sshHosts");
  const remoteT = useTranslations("remote");
  const commonT = useTranslations("common");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={busy}
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`${commonT("more")} · ${label}`}
          />
        }
      >
        <Ellipsis className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44 max-w-xs">
        {routes.map((route) => {
          if (route.kind === "relay" && machine) return null;
          const ssh = sshHostOf(route, sshHosts);
          const title =
            route.kind === "https"
              ? `HTTPS · ${route.origin}`
              : route.kind === "relay"
                ? `${t("relay")} · ${route.relayUrl}`
                : `SSH · ${ssh?.target || label}`;
          const routeOnly = routes.length > 1;
          return (
            <DropdownMenuGroup key={route.id}>
              {route.kind !== "ssh" && (
                <DropdownMenuLabel className="truncate" title={title}>
                  {title}
                </DropdownMenuLabel>
              )}
              {ssh && (
                <DropdownMenuItem onClick={() => onEditSsh(ssh)}>
                  <Pencil />
                  {commonT("edit")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                variant="destructive"
                onClick={() =>
                  onRemoveRoute({
                    id,
                    label: routeOnly ? title : label,
                    routeId: route.id,
                    routeOnly,
                  })
                }
              >
                <Trash2 />
                {routeOnly ? t("removeRoute") : sshT("remove")}
              </DropdownMenuItem>
            </DropdownMenuGroup>
          );
        })}
        {machine && (
          <DropdownMenuGroup>
            <DropdownMenuLabel className="truncate">
              {t("relay")} · {machine.platform}
            </DropdownMenuLabel>
            <DropdownMenuItem
              disabled={busy}
              onClick={() => onRenameMachine(machine)}
            >
              <Pencil />
              <span className="truncate">
                {remoteT("renameMachine", { name: machine.name })}
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={busy}
              variant="destructive"
              onClick={() => onRemoveMachine(machine)}
            >
              <Trash2 />
              {t("removeFromRelay")}
            </DropdownMenuItem>
          </DropdownMenuGroup>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const RelayConnectDialog = ({
  defaultRelayUrl,
  isChange,
  onClose,
  onSubmit,
}: {
  defaultRelayUrl: string;
  isChange: boolean;
  onClose: () => void;
  onSubmit: (params: { relayUrl: string; apiKey: string }) => Promise<void>;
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
      await onSubmit({ apiKey: apiKey.trim(), relayUrl: relayUrl.trim() });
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
