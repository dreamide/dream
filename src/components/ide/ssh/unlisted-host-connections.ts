import { sshHostOf } from "@dream/desktop-shared/routes-to-dial.js";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { SavedHostConnection, SshHostConfig } from "@/types/ide";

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
 * Saved remote connections that appear in the host switcher (`listHostChoices`)
 * yet are not currently represented under SSH hosts or active Relay machines in
 * Settings > Connections (for example legacy paired HTTPS hosts, or relay hosts
 * from a disconnected or changed relay).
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
