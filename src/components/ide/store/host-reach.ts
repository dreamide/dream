import type { StoreApi } from "zustand";
import { connectionSupervisor } from "@/lib/connections/runtime";
import type {
  ConnectionState,
  ConnectionStatus,
} from "@/lib/connections/supervisor";
import { getDesktopApi } from "@/lib/electron";
import type { DesktopApi, HostConnectionState } from "@/types/ide";
import { watchHostBrowser } from "./host-browser-watch";
import type { IdeState } from "./ide-store-types";

/** The selected Host's connection, as the connection supervisor has it. */
export type HomeConnection = Pick<ConnectionState, "status" | "error">;

/** What readiness is read from in the store. */
export type ReachState = Pick<IdeState, "homeCatalog">;

export const isCatalogLoaded = (state: ReachState): boolean =>
  state.homeCatalog.loaded;

/** The store the owner follows. */
export type FollowedStore = Pick<StoreApi<IdeState>, "getState" | "subscribe">;

/** The selected Host's connection now. */
export const homeConnection = (): HomeConnection => connectionSupervisor.get();

/** Map connection status to the state shown by the Host notice. */
export const HOME_HOST_STATE: Record<ConnectionStatus, HostConnectionState> = {
  connecting: "connecting",
  incompatible: "failed",
  offline: "disconnected",
  ready: "connected",
  reconnecting: "reconnecting",
  unauthorized: "failed",
};

export const isHostConnected = (_state: ReachState, home = homeConnection()) =>
  home.status === "ready";
export const isHostReady = (state: ReachState, home = homeConnection()) =>
  isHostConnected(state, home) && isCatalogLoaded(state);
type Bridge = Pick<DesktopApi, "hostMode" | "externalOrigin">;
export const lendsBrowser = (desktop: Bridge | null) =>
  desktop?.hostMode === "detached" && !desktop.externalOrigin;
type Watch = (store: FollowedStore) => () => void;
export const createHostReach = (
  get: () => ReachState,
  {
    home = homeConnection,
    watchCatalog,
    watchBrowser = watchHostBrowser,
    desktop = getDesktopApi,
  }: {
    home?: () => HomeConnection;
    watchCatalog?: Watch;
    watchBrowser?: Watch;
    desktop?: () => Bridge | null;
  } = {},
) => {
  const isReady = (state: ReachState) => isHostReady(state, home());
  return {
    isReady,
    reach: async () => isReady(get()),
    follow(store: FollowedStore) {
      const stop = watchCatalog?.(store);
      const stopBrowser = lendsBrowser(desktop()) ? watchBrowser(store) : null;
      return () => {
        stop?.();
        stopBrowser?.();
      };
    },
  };
};
export type HostReach = ReturnType<typeof createHostReach>;
