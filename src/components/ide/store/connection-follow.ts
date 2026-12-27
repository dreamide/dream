/** Binds existing store owners to the Connection runtime's recovery policy. */

import type { ConnectionRecovery } from "@/lib/connections/recovery";
import { connectionRecovery } from "@/lib/connections/runtime";
import type { HostCatalogLifecycle } from "./catalog-actions";
import { isCatalogLoaded } from "./host-reach";
import type { IdeState, IdeStoreSet } from "./ide-store-types";

export interface FollowConnectionsOptions {
  reattach: () => void;
  recovery?: ConnectionRecovery;
}

export const followConnections = (
  store: {
    setState: IdeStoreSet;
    getState: () => IdeState;
  },
  /** The store's catalog readiness (store/catalog-actions.ts). */
  catalogs: HostCatalogLifecycle,
  { reattach, recovery = connectionRecovery }: FollowConnectionsOptions,
) => {
  return recovery.bindWorkspace({
    // Transport, not readiness: recovery is what brings the catalog in.
    hydrated: () => store.getState().stateHydrated,
    isLoaded: () => isCatalogLoaded(store.getState()),
    catalogs: {
      suspend: catalogs.suspend,
      resume: catalogs.resume,
      refresh: catalogs.refresh,
    },
    reattach,
  });
};
