import {
  connectionOfSshHost,
  sshHostOf,
} from "@dream/desktop-shared/routes-to-dial.js";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type {
  RelayMachineInfo,
  SavedHostConnection,
  SshHostConfig,
} from "@/types/ide";

export interface RelayHostsSnapshot {
  loaded: boolean;
  relayUrl: string | null;
  machineIds: readonly string[];
}

export const INITIAL_RELAY_SNAPSHOT: RelayHostsSnapshot = {
  loaded: false,
  relayUrl: null,
  machineIds: [],
};

export interface UnlistedSavedHost {
  id: string;
  label: string;
  detail: string;
  connection: SavedHostConnection;
}

/**
 * Saved hosts without a configured SSH target or current relay listing.
 * Keep these manageable even after switching or disconnecting relays.
 */
export function listUnlistedHostConnections(
  connections: readonly SavedHostConnection[],
  sshHosts: readonly SshHostConfig[],
  relaySnapshot: RelayHostsSnapshot,
): UnlistedSavedHost[] {
  const activeRelayMachines = new Set(relaySnapshot.machineIds);
  const results: UnlistedSavedHost[] = [];

  for (const connection of connections) {
    if (connection.id === LOCAL_HOST_ID) continue;

    if (
      connection.routes.some((route) => sshHostOf(route, sshHosts) !== null)
    ) {
      continue;
    }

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
    const detail = directRoute?.origin ?? relayRoute?.relayUrl ?? "";

    results.push({
      id: connection.id,
      label,
      detail,
      connection,
    });
  }

  return results;
}

interface SettingsHost {
  id: string;
  label: string;
  connection?: SavedHostConnection;
  machine?: RelayMachineInfo;
}

/** Group by workspace connection id, matching relay discovery by persistent host identity. */
export function listSettingsHosts(
  connections: readonly SavedHostConnection[],
  sshHosts: readonly SshHostConfig[],
  machines: readonly RelayMachineInfo[],
  relayUrl: string | null,
  loading: boolean,
) {
  const rows = new Map<string, SettingsHost>();
  for (const ssh of sshHosts) {
    const connection = connectionOfSshHost(connections, ssh.id) ?? undefined;
    const id = connection?.id ?? ssh.id;
    if (id === LOCAL_HOST_ID || rows.has(id)) continue;
    rows.set(id, {
      id,
      label: connection?.label || ssh.label || ssh.target,
      connection,
    });
  }

  for (const machine of machines) {
    const connection = connections.find(
      (host) => host.hostId === machine.id || host.id === machine.id,
    );
    const id = connection?.id ?? machine.id;
    if (id === LOCAL_HOST_ID) continue;
    rows.set(id, {
      id,
      label: rows.get(id)?.label || machine.name,
      connection,
      machine,
    });
  }

  for (const saved of listUnlistedHostConnections(connections, sshHosts, {
    loaded: !loading,
    relayUrl,
    machineIds: machines.map((machine) => machine.id),
  })) {
    if (!rows.has(saved.id)) rows.set(saved.id, saved);
  }
  return [...rows.values()];
}
