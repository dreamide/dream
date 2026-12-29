import { useSyncExternalStore } from "react";
import { connectionSupervisor as supervisor } from "./runtime";
export const useConnectionState = () =>
  useSyncExternalStore(supervisor.subscribe, supervisor.get, supervisor.get);
