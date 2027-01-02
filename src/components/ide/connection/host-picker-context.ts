import { createContext, useContext } from "react";
import { getDesktopApi } from "@/lib/electron";
import type { HostDestination, SavedHost } from "@/types/ide";

type HostPicker = {
  hosts: SavedHost[];
  hostsReady: boolean;
  setupOrigin?: string | null;
  starting: boolean;
  cancellable: boolean;
  retry?: HostDestination;
  error?: string;
  edit: (host?: SavedHost) => void;
  connect: (host?: HostDestination) => void;
  setEnabled: (host: SavedHost, enabled: boolean) => void;
  forget: (host: SavedHost) => void;
};

// Keep the context stable when Fast Refresh replaces the picker component.
export const HostPickerContext = createContext<HostPicker | null>(null);
export const useHostPicker = () => useContext(HostPickerContext);
export const hostLabel = (host: HostDestination) =>
  host.name || new URL(host.origin).host;

/**
 * The Host this window is on and the others it can switch to, or null while
 * this computer is the only one in use. The title bar and Settings name the
 * Host by this one rule, so nobody meets the idea before they need it.
 * `name` is null for this computer.
 */
export const useNamedHost = () => {
  const picker = useHostPicker();
  if (!picker) return null;
  const origin = getDesktopApi()?.externalOrigin ?? null;
  const choices = picker.hosts.filter((host) => host.enabled !== false);
  if (choices.length === 0 && !origin) return null;
  const host = picker.hosts.find((entry) => entry.origin === origin);
  return {
    choices,
    connect: picker.connect,
    name: host ? hostLabel(host) : origin,
    origin,
  };
};
