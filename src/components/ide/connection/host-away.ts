import { getClientPlatform } from "@/lib/connections/platform";
import type { HostConnectionState } from "@/types/ide";
import {
  HOME_HOST_STATE,
  type HomeConnection,
  homeConnection,
  isHostReady,
  type ReachState,
} from "../store/host-reach";

/** A project's host while it is not there to work with. */
export interface HostAway {
  label: string;
  state: HostConnectionState;
  error: string | null;
}

/**
 * the Host while it is not ready (store/host-reach.ts), named by `labelOf`: not
 * connected, or connected with its catalog not loaded yet (its projects
 * show from their cached snapshot). Null while it is ready.
 */
export const awayHost = (
  state: ReachState,

  home: HomeConnection = homeConnection(),
): HostAway | null => {
  if (isHostReady(state, home)) return null;

  const catalogError = home.status === "ready" ? state.homeCatalog.error : null;
  return {
    error: catalogError ?? home.error,

    label: getClientPlatform().homeLabel,
    state: catalogError !== null ? "failed" : HOME_HOST_STATE[home.status],
  };
};
export const isHostAway = (
  state: ReachState,
  project: object | null | undefined,
  home = homeConnection(),
) => (project ? awayHost(state, home) : null);
