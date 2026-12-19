/**
 * Headless controller and row projection for the Desktop Connections settings
 * page: relay polling with overlapping-request guards, unified busy/error
 * state, canonical machine↔connection matching, and route/host commands.
 */

import {
  connectionOfSshHost,
  connectionRoutes,
  sshHostOf,
} from "@dream/desktop-shared/routes-to-dial.js";
import { desktopErrorMessage } from "@/lib/electron";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type {
  DesktopApi,
  HostConnectionState,
  HostRoute,
  RelayConfigState,
  RelayMachineInfo,
  SavedHostConnection,
  SshHostConfig,
} from "@/types/ide";
import type { HostRuntimeState } from "../store/ide-store-types";

export interface SettingsHostRow {
  id: string;
  label: string;
  connection?: SavedHostConnection;
  machine?: RelayMachineInfo;
  routes: HostRoute[];
  state: HostConnectionState;
  live: boolean;
  connecting: boolean;
  canDialDirect: boolean;
  canConnect: boolean;
  activeRouteKind: HostRoute["kind"] | null;
  hasSsh: boolean;
  hasHttps: boolean;
  hasSavedRelay: boolean;
  detail: string | undefined;
  error: string | null;
}

export interface PendingRouteRemoval {
  id: string;
  label: string;
  routeId: string;
  routeOnly: boolean;
}

export interface ConnectionsSettingsState {
  config: RelayConfigState | null;
  machines: RelayMachineInfo[];
  loading: boolean;
  busy: boolean;
  actionError: string | null;
  refreshError: string | null;
}

export interface ConnectionsSettingsStorePort {
  getState: () => {
    hostConnections: SavedHostConnection[];
    hosts: Record<string, HostRuntimeState>;
    settings: { sshHosts: SshHostConfig[] };
    connectHost: (hostId: string) => Promise<boolean>;
    disconnectHost: (hostId: string) => Promise<void>;
    removeSshHost: (hostId: string) => Promise<void>;
    setHostRoutes: (
      hostId: string,
      routes: SavedHostConnection["routes"],
    ) => Promise<void>;
    upsertRelayHost: (
      machine: {
        id: string;
        name: string;
        publicKey: string;
        fingerprint: string;
      },
      relayUrl: string,
    ) => string;
    renameHostConnection: (hostId: string, label: string) => void;
    removeRelayHost: (machineId: string) => Promise<void>;
    updateSshHost: (
      id: string,
      values: Pick<SshHostConfig, "label" | "target">,
    ) => Promise<void>;
    setActiveHostId: (hostId: string) => void;
    setSettingsOpen: (open: boolean) => void;
  };
}

export type ConnectionsDesktopPort = Pick<
  DesktopApi,
  | "relayConnect"
  | "relayDeleteMachine"
  | "relayDisconnect"
  | "relayGetConfig"
  | "relayListMachines"
  | "relayRenameMachine"
>;

/**
 * Single canonical rule matching a Relay machine to a Saved host connection:
 * persistent host identity first, then a saved relay route on the same relay.
 */
export function findSavedConnectionForMachine(
  connections: readonly SavedHostConnection[],
  machine: Pick<RelayMachineInfo, "id">,
  relayUrl: string | null,
): SavedHostConnection | undefined {
  return (
    connections.find(
      (host) => host.hostId === machine.id || host.id === machine.id,
    ) ??
    connections.find((host) =>
      host.routes.some(
        (route) =>
          route.kind === "relay" &&
          route.machineId === machine.id &&
          (!relayUrl || route.relayUrl === relayUrl),
      ),
    )
  );
}

interface UnlistedHost {
  id: string;
  label: string;
  connection: SavedHostConnection;
}

function listUnlistedConnections(
  connections: readonly SavedHostConnection[],
  sshHosts: readonly SshHostConfig[],
  relaySnapshot: {
    loaded: boolean;
    relayUrl: string | null;
    machineIds: readonly string[];
  },
): UnlistedHost[] {
  const activeRelayMachines = new Set(relaySnapshot.machineIds);
  const results: UnlistedHost[] = [];

  for (const connection of connections) {
    if (connection.id === LOCAL_HOST_ID) continue;
    if (connection.routes.some((route) => sshHostOf(route, sshHosts) !== null))
      continue;

    const relayRoute = connection.routes.find(
      (route) => route.kind === "relay",
    );
    if (relayRoute) {
      if (!relaySnapshot.loaded) continue;
      if (
        relaySnapshot.relayUrl &&
        connection.routes.some(
          (route) =>
            route.kind === "relay" &&
            route.relayUrl === relaySnapshot.relayUrl &&
            activeRelayMachines.has(route.machineId),
        )
      ) {
        continue;
      }
    }

    const directRoute = connection.routes.find(
      (route) => route.kind === "https",
    );
    const label =
      connection.label ||
      directRoute?.origin ||
      relayRoute?.machineId ||
      connection.id;
    results.push({ connection, id: connection.id, label });
  }
  return results;
}

/**
 * Projects all remote hosts (SSH targets, Relay-discovered machines, and
 * unlisted saved connections) into uniform settings rows.
 */
export function projectSettingsHostRows({
  connections,
  sshHosts,
  hosts = {},
  machines,
  relayUrl,
  loading,
}: {
  connections: readonly SavedHostConnection[];
  sshHosts: readonly SshHostConfig[];
  hosts?: Record<string, HostRuntimeState | undefined>;
  machines: readonly RelayMachineInfo[];
  relayUrl: string | null;
  loading: boolean;
}): SettingsHostRow[] {
  const localMachineId = connections.find(
    (host) => host.id === LOCAL_HOST_ID,
  )?.hostId;
  const remoteMachines = machines.filter((m) => m.id !== localMachineId);

  const grouped = new Map<
    string,
    {
      id: string;
      label: string;
      connection?: SavedHostConnection;
      machine?: RelayMachineInfo;
    }
  >();

  for (const ssh of sshHosts) {
    const connection = connectionOfSshHost(connections, ssh.id) ?? undefined;
    const id = connection?.id ?? ssh.id;
    if (id === LOCAL_HOST_ID || grouped.has(id)) continue;
    grouped.set(id, {
      connection,
      id,
      label: connection?.label || ssh.label || ssh.target,
    });
  }

  for (const machine of remoteMachines) {
    const connection = findSavedConnectionForMachine(
      connections,
      machine,
      relayUrl,
    );
    const id = connection?.id ?? machine.id;
    if (id === LOCAL_HOST_ID) continue;
    grouped.set(id, {
      connection,
      id,
      label: grouped.get(id)?.label || machine.name,
      machine,
    });
  }

  for (const saved of listUnlistedConnections(connections, sshHosts, {
    loaded: !loading,
    machineIds: remoteMachines.map((machine) => machine.id),
    relayUrl,
  })) {
    if (!grouped.has(saved.id)) grouped.set(saved.id, saved);
  }

  return [...grouped.values()].map(({ id, label, connection, machine }) => {
    const runtime = hosts[id];
    const state = runtime?.state ?? "idle";
    const live = state === "connected" || state === "reconnecting";
    const connecting = state === "connecting";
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
        : Boolean(savedRelay && savedRelay.relayUrl === relayUrl));
    const active =
      state === "connected"
        ? routes.find((route) => route.id === runtime?.routeId)
        : null;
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

    return {
      activeRouteKind: active?.kind ?? null,
      canConnect,
      canDialDirect,
      connecting,
      connection,
      detail,
      error: runtime?.error ?? null,
      hasHttps: direct.some((route) => route.kind === "https"),
      hasSavedRelay: Boolean(savedRelay),
      hasSsh: direct.some((route) => route.kind === "ssh"),
      id,
      label,
      live,
      machine,
      routes,
      state,
    };
  });
}

export function createConnectionsSettingsController({
  getDesktop,
  store,
  formatError = desktopErrorMessage,
}: {
  getDesktop: () => Partial<ConnectionsDesktopPort> | null | undefined;
  store: ConnectionsSettingsStorePort;
  formatError?: (error: unknown) => string;
}) {
  let state: ConnectionsSettingsState = {
    actionError: null,
    busy: false,
    config: null,
    loading: true,
    machines: [],
    refreshError: null,
  };
  let refreshSeq = 0;
  const listeners = new Set<() => void>();

  const update = (patch: Partial<ConnectionsSettingsState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    update({ actionError: null, busy: true });
    try {
      await work();
      return true;
    } catch (reason) {
      update({ actionError: formatError(reason) });
      return false;
    } finally {
      update({ busy: false });
    }
  };

  const refresh = async (): Promise<void> => {
    const request = ++refreshSeq;
    const desktop = getDesktop();
    try {
      const cfg = (await desktop?.relayGetConfig?.()) ?? {
        configured: false,
        relayUrl: "",
      };
      // A relay change and a background refresh can overlap. Never pair
      // one server's machine list with another server's address.
      let listed: RelayMachineInfo[] = [];
      try {
        if (cfg.configured && desktop?.relayListMachines) {
          listed = (await desktop.relayListMachines()).machines;
        }
      } finally {
        if (request === refreshSeq) {
          update({
            config: cfg,
            loading: false,
            machines: listed,
            refreshError: null,
          });
        }
      }
    } catch (reason) {
      if (request !== refreshSeq) return;
      update({
        loading: false,
        machines: [],
        refreshError: formatError(reason),
      });
    }
  };

  return {
    getSnapshot: () => state,

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    clearActionError() {
      if (state.actionError !== null) update({ actionError: null });
    },

    refresh,

    refreshWithBusy: () => run(refresh),

    connectRelay: async (params: { relayUrl: string; apiKey: string }) => {
      const desktop = getDesktop();
      await desktop?.relayConnect?.(params);
      await refresh();
    },

    disconnectRelay: () =>
      run(async () => {
        await getDesktop()?.relayDisconnect?.();
        await refresh();
      }),

    renameRelayMachine: (target: RelayMachineInfo, nextName: string) => {
      const trimmed = nextName.trim();
      const rename = getDesktop()?.relayRenameMachine;
      if (!trimmed || state.busy || !rename) return Promise.resolve(false);
      return run(async () => {
        const updated = await rename(target.id, trimmed);
        update({
          machines: state.machines.map((m) =>
            m.id === updated.id ? updated : m,
          ),
        });
        const currentStore = store.getState();
        const saved = findSavedConnectionForMachine(
          currentStore.hostConnections,
          target,
          state.config?.configured ? state.config.relayUrl : null,
        );
        if (saved && saved.label === target.name) {
          currentStore.renameHostConnection(saved.id, updated.name);
        }
      });
    },

    deleteRelayMachine: (target: RelayMachineInfo) =>
      run(async () => {
        await getDesktop()?.relayDeleteMachine?.(target.id);
        await store.getState().removeRelayHost(target.id);
        await refresh();
      }),

    toggleConnection: (row: SettingsHostRow) =>
      run(async () => {
        const current = store.getState();
        if (row.live) {
          await current.disconnectHost(row.id);
          return;
        }
        const relayUrl = state.config?.configured
          ? state.config.relayUrl
          : null;
        const connectionId =
          row.machine?.online &&
          relayUrl &&
          (!row.canDialDirect ||
            row.connection?.fingerprint === row.machine.fingerprint)
            ? current.upsertRelayHost(row.machine, relayUrl)
            : row.id;
        if (
          (await current.connectHost(connectionId)) &&
          row.machine &&
          !row.canDialDirect
        ) {
          current.setActiveHostId(connectionId);
          current.setSettingsOpen(false);
        }
      }),

    removeRouteOrHost: ({ id, routeId, routeOnly }: PendingRouteRemoval) =>
      run(async () => {
        const current = store.getState();
        const saved = current.hostConnections.find((host) => host.id === id);
        if (saved) {
          const remaining = saved.routes.filter(
            (route) => route.id !== routeId,
          );
          if (remaining.length === saved.routes.length) return;
          if (remaining.length) {
            await current.setHostRoutes(id, remaining);
            return;
          }
        }
        if (!routeOnly) await current.removeSshHost(id);
      }),

    saveSshHost: (
      values: Pick<SshHostConfig, "label" | "target">,
      addNew: (
        values: Pick<SshHostConfig, "label" | "target">,
      ) => SshHostConfig,
      editingId?: string,
    ) =>
      run(async () => {
        const current = store.getState();
        if (editingId) {
          await current.updateSshHost(editingId, values);
        } else {
          const created = addNew(values);
          await current.connectHost(created.id);
        }
      }),
  };
}
