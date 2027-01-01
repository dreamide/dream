import { createContext, useContext } from "react";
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
