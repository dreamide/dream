/** Binds existing store owners to the Connection runtime's recovery policy. */

import type { ConnectionRecovery } from "@/lib/connections/recovery";
import {
  connectionRecovery,
  connectionSupervisor,
} from "@/lib/connections/runtime";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { reattachChatStreams } from "../chat/chat-runtime";
import type {
  HostCatalogLifecycle,
  HostIdentityError,
} from "./catalog-actions";
import { isCatalogLoaded, recoverableHostIds } from "./host-reach";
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
  if (refuse) {
    catalogs.setIdentityRefusedHandler?.(async (hostId, error) => {
      if (hostId !== LOCAL_HOST_ID) {
        await refuse(hostId, error);
      } else {
        connectionSupervisor.set(hostId, "incompatible", error.message);
      }
    });
  }
  return recovery.bindWorkspace({
    // Transport, not readiness: recovery is what brings the catalog in.
    hosts: () => recoverableHostIds(store.getState()),
    isConnecting,
    isLoaded: (hostId) => isCatalogLoaded(store.getState(), hostId),
    catalogs: {
      suspend: catalogs.suspend,
      resume: catalogs.resume,
      refresh: catalogs.refresh,
    },
    reattach: reattachChatStreams,
  });
};
