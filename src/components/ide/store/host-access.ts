import { useSyncExternalStore } from "react";

/**
 * Whether this device may change the selected Host's settings: `view` when
 * the Host said it may not, `unknown` until it says. Each Host has its own
 * window, so this is only ever about one. The Host enforces it either way.
 */
export type HostAccess = "unknown" | "manage" | "view";

let access: HostAccess = "unknown";
const listeners = new Set<() => void>();

export const getHostAccess = () => access;
export const setHostAccess = (next: HostAccess) => {
  if (next === access) return;
  access = next;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const useHostAccess = () =>
  useSyncExternalStore(subscribe, getHostAccess, getHostAccess);
