import { getDesktopApi } from "../electron";
import { createConnectionRecovery } from "./recovery";
import { createConnectionSupervisor, createPageLifecycle } from "./supervisor";
export const connectionSupervisor = createConnectionSupervisor();
export const connectionRecovery =
  createConnectionRecovery(connectionSupervisor);
let started = false;
export const startConnectionRuntime = () => {
  if (started || typeof window === "undefined") return;
  started = true;
  if (getDesktopApi()?.hostMode === "in-process")
    connectionSupervisor.set("ready");
  else connectionSupervisor.judgeByRequests();
  connectionRecovery.start({ lifecycle: createPageLifecycle() });
};
