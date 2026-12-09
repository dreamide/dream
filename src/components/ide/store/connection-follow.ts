/** Binds existing store owners to the Connection runtime's recovery policy. */

import type { ConnectionRecovery } from "@/lib/connections/recovery";
import {
  connectionRecovery,
  connectionSupervisor,
} from "@/lib/connections/runtime";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { reattachChatStreams } from "../chat/chat-runtime";
import { catalogBaselines } from "./catalog-baselines";
import {
  type HostCatalogLifecycle,
  HostIdentityError,
} from "./host-catalog-lifecycle";
import { recoverableHostIds } from "./host-reach";
import type { IdeState, IdeStoreSet } from "./ide-store-types";

export interface FollowConnectionsOptions {
  recovery?: ConnectionRecovery;
  isConnecting?: (hostId: string) => boolean;
  /** Disconnects and records an identity refusal for a remote host. */
  refuse?: (hostId: string, error: HostIdentityError) => Promise<void>;
}

export const followConnections = (
  store: {
    setState: IdeStoreSet;
    getState: () => IdeState;
  },
  /** The store's catalog readiness (store/catalog-actions.ts). */
  catalogs: HostCatalogLifecycle,
  {
    recovery = connectionRecovery,
    isConnecting,
    refuse,
  }: FollowConnectionsOptions = {},
) => {
  return recovery.bindWorkspace({
    // Transport, not readiness: recovery is what brings the catalog in.
    hosts: () => recoverableHostIds(store.getState()),
    isConnecting,
    isLoaded: catalogBaselines.hasBaseline,
    catalogs: {
      suspend: catalogs.suspend,
      resume: catalogs.resume,
      async refresh(hostId) {
        try {
          await catalogs.refresh(hostId);
        } catch (error) {
          // Main reports its own refusals with the status (host-actions.ts).
          // This is the window's own catalog check, which main cannot make:
          // the home host, a host another connection already has, or ids
          // that collide with another host's. Remote hosts must be refused
          // (disconnected in main + stopped) so they never auto-retry.
          if (error instanceof HostIdentityError) {
            if (hostId !== LOCAL_HOST_ID && refuse) {
              await refuse(hostId, error);
            } else {
              connectionSupervisor.set(hostId, "incompatible", error.message);
            }
          }
          throw error;
        }
      },
    },
    reattach: reattachChatStreams,
  });
};
