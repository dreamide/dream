/** One entry and one connection control per remote host, regardless of route. */
import {
  connectionRoutes,
  sshHostOf,
} from "@dream/desktop-shared/routes-to-dial.js";
import {
  Ellipsis,
  ExternalLink,
  Laptop,
  Pencil,
  Plug,
  PlugZap,
  Plus,
  Server,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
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
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot, type StatusDotColor } from "@/components/ui/status-dot";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type {
  HostConnectionState,
  HostRoute,
  RelayMachineInfo,
  SshHostConfig,
} from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { SettingsGroup } from "../settings/settings-shared";
import {
  EMPTY_HOST_FORM,
  type HostFormValues,
  SshHostDialog,
  useAddSshHost,
  useHostStateLabel,
} from "./ssh-hosts-settings-section";
import { listSettingsHosts } from "./unlisted-host-connections";

interface PendingRemove {
  id: string;
  label: string;
  routeId: string;
  routeOnly: boolean;
}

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

interface RelayActions {
  relayBusy: boolean;
  onRenameMachine: (machine: RelayMachineInfo) => void;
  onRemoveMachine: (machine: RelayMachineInfo) => void;
}

export function ConnectionsSettingsSection({
  relayUrl,
  machines,
  onConnectRelay,
  loading,
  relayBusy,
  onRenameMachine,
  onRemoveMachine,
}: RelayActions & {
  relayUrl: string | null;
  machines: RelayMachineInfo[];
  onConnectRelay?: () => void;
  loading: boolean;
}) {
  const t = useTranslations("connections");
  const sshT = useTranslations("sshHosts");
  const remoteT = useTranslations("remote");
  const local = useConnectionState(LOCAL_HOST_ID);
  const localReady = local.status === "ready";
  const hostConnections = useIdeStore((state) => state.hostConnections);
  const sshHosts = useIdeStore((state) => state.settings.sshHosts);
  const hosts = useIdeStore((state) => state.hosts);
  const stateLabel = useHostStateLabel();
  const saveSsh = useAddSshHost();

  const [sshForm, setSshForm] = useState<{ edit?: SshHostConfig } | null>(null);
  const [pendingRemove, setPendingRemove] = useState<PendingRemove | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const rows = listSettingsHosts(
    hostConnections,
    sshHosts,
    machines,
    relayUrl,
    loading,
  );

  const run = async (work: () => Promise<unknown>) => {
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

  const save = (values: HostFormValues) => {
    const editing = sshForm?.edit;
    setSshForm(null);
    void run(async () => {
      const state = useIdeStore.getState();
      if (editing) {
        await state.updateSshHost(editing.id, values);
      } else {
        const created = saveSsh(values);
        await state.connectHost(created.id);
      }
    });
  };

  const remove = async ({ id, routeId, routeOnly }: PendingRemove) => {
    const state = useIdeStore.getState();
    const saved = state.hostConnections.find((host) => host.id === id);
    if (saved) {
      const remaining = saved.routes.filter((route) => route.id !== routeId);
      if (remaining.length === saved.routes.length) return;
      if (remaining.length) return state.setHostRoutes(id, remaining);
    }
    if (!routeOnly) await state.removeSshHost(id);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56 space-y-1">
          <h3 className="font-medium text-base">{t("hosts")}</h3>
          <p className="text-muted-foreground text-sm">{t("description")}</p>
        </div>
        {onConnectRelay && (
          <Button
            size="sm"
            type="button"
            variant="outline"
            onClick={onConnectRelay}
            disabled={relayBusy}
          >
            <PlugZap />
            {remoteT("relayConnectAction")}
          </Button>
        )}
        <Button
          disabled={busy}
          onClick={() => setSshForm({})}
          size="sm"
          type="button"
        >
          <Plus className="size-4" />
          {sshT("add")}
        </Button>
      </div>
      {error && (
        <p className="break-words text-destructive text-sm" role="alert">
          {error}
        </p>
      )}

      <SettingsGroup>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <Laptop className="size-4 shrink-0 text-muted-foreground" />
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <span className="font-medium text-sm">{sshT("localMachine")}</span>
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
        {rows.map(({ id, label, connection, machine }) => {
          const runtime = hosts[id];
          const state = runtime?.state ?? "idle";
          const live = state === "connected" || state === "reconnecting";
          const connecting = state === "connecting";
          const dot = STATE_DOTS[state];
          const routes =
            connection || !machine ? connectionRoutes(connection, id) : [];
          const direct = routes.filter(
            (route) => route.kind === "ssh" || route.kind === "https",
          );
          const canDialDirect = direct.some(
            (route) => route.kind === "https" || sshHostOf(route, sshHosts),
          );
          const savedRelay = routes.find((route) => route.kind === "relay");
          const canConnect =
            canDialDirect ||
            (machine
              ? machine.online
              : !!savedRelay && savedRelay.relayUrl === relayUrl);
          const active =
            state === "connected"
              ? routes.find((route) => route.id === runtime.routeId)
              : null;
          const activeMethod =
            active?.kind === "relay" ? t("relay") : active?.kind.toUpperCase();
          const methods = [
            direct.some((route) => route.kind === "ssh") && "SSH",
            direct.some((route) => route.kind === "https") && "HTTPS",
            machine
              ? `${t("relay")} (${remoteT(machine.online ? "machineOnline" : "machineOffline")})`
              : savedRelay && t("relay"),
          ].filter(Boolean);
          const detail =
            direct
              .map((route) =>
                route.kind === "https"
                  ? route.origin
                  : sshHostOf(route, sshHosts)?.target,
              )
              .filter(Boolean)
              .join(", ") ||
            machine?.platform ||
            savedRelay?.relayUrl;
          const toggle = async () => {
            const store = useIdeStore.getState();
            if (live) return store.disconnectHost(id);
            const connectionId =
              machine?.online &&
              relayUrl &&
              (!canDialDirect ||
                connection?.fingerprint === machine.fingerprint)
                ? store.upsertRelayHost(machine, relayUrl)
                : id;
            if (
              (await store.connectHost(connectionId)) &&
              machine &&
              !canDialDirect
            ) {
              store.setActiveHostId(connectionId);
              store.setSettingsOpen(false);
            }
          };
          return (
            <div
              className="flex flex-wrap items-center gap-3 px-4 py-3"
              key={id}
            >
              <Server className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1 basis-44 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate font-medium text-sm" title={label}>
                    {label}
                  </span>
                  <Badge className="shrink-0 gap-1.5" variant="outline">
                    <StatusDot color={dot.color} pulse={dot.pulse} />
                    {stateLabel(state)}
                    {activeMethod && methods.length > 1 && ` · ${activeMethod}`}
                  </Badge>
                </div>
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
                  <span className="font-medium">{methods.join(" · ")}</span>
                  {detail && detail !== label && (
                    <span className="truncate font-mono" title={detail}>
                      {detail}
                    </span>
                  )}
                </div>
                {runtime?.error && (
                  <div
                    className="select-text whitespace-pre-wrap break-words text-destructive text-xs"
                    role="alert"
                  >
                    {runtime.error}
                  </div>
                )}
              </div>
              <div className="ml-auto flex items-center gap-2">
                <Button
                  aria-busy={connecting}
                  disabled={
                    busy ||
                    connecting ||
                    (!live && (!canConnect || (!!machine && relayBusy)))
                  }
                  onClick={() => void run(toggle)}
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
                <HostRouteMenu
                  id={id}
                  label={label}
                  routes={routes}
                  machine={machine}
                  busy={busy}
                  relayBusy={relayBusy}
                  onEditSsh={(edit) => setSshForm({ edit })}
                  onRemoveRoute={setPendingRemove}
                  onRenameMachine={onRenameMachine}
                  onRemoveMachine={onRemoveMachine}
                />
              </div>
            </div>
          );
        })}
      </SettingsGroup>

      {sshForm && (
        <SshHostDialog
          initial={sshForm.edit ?? EMPTY_HOST_FORM}
          isNew={!sshForm.edit}
          onCancel={() => setSshForm(null)}
          onSave={save}
        />
      )}

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) setPendingRemove(null);
        }}
        open={!!pendingRemove}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {sshT("removeTitle", { name: pendingRemove?.label ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pendingRemove?.routeOnly
                ? t("removeRouteHint")
                : sshT("removeDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{sshT("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingRemove) void run(() => remove(pendingRemove));
                setPendingRemove(null);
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
}

function HostRouteMenu({
  id,
  label,
  routes,
  machine,
  busy,
  relayBusy,
  onEditSsh,
  onRemoveRoute,
  onRenameMachine,
  onRemoveMachine,
}: RelayActions & {
  id: string;
  label: string;
  routes: HostRoute[];
  machine?: RelayMachineInfo;
  busy: boolean;
  onEditSsh: (ssh: SshHostConfig) => void;
  onRemoveRoute: (target: PendingRemove) => void;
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
              <DropdownMenuLabel className="truncate" title={title}>
                {title}
              </DropdownMenuLabel>
              {ssh && (
                <DropdownMenuItem onClick={() => onEditSsh(ssh)}>
                  <Pencil />
                  {sshT("editHost")}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                variant="destructive"
                onClick={() =>
                  onRemoveRoute({
                    id,
                    routeId: route.id,
                    routeOnly,
                    label: routeOnly ? title : label,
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
              disabled={relayBusy}
              onClick={() => onRenameMachine(machine)}
            >
              <Pencil />
              <span className="truncate">
                {remoteT("renameMachine", { name: machine.name })}
              </span>
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={relayBusy}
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
