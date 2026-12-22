/**
 * The client's connection runtime: its one supervisor, started once at
 * startup. A detached local host and a browser client's home host
 * are judged by requests. An in-process host is always ready, and SSH
 * follows main-process status events.
 */
import { LOCAL_HOST_ID } from "../host-routing";
import { getClientPlatform } from "./platform";
import { createConnectionRecovery } from "./recovery";
import {
  setWebRelayMachineIdentityChangedHandler,
  setWebRelayTunnelClosedHandler,
  webRelay,
} from "./relay-web";
import { createConnectionSupervisor, createPageLifecycle } from "./supervisor";

export const connectionSupervisor = createConnectionSupervisor();
export const connectionRecovery = createConnectionRecovery(
  connectionSupervisor,
  (hostId) => getClientPlatform().transport.canReach(hostId),
);

setWebRelayMachineIdentityChangedHandler((hostId) => {
  connectionSupervisor.clear(hostId);
});

setWebRelayTunnelClosedHandler((hostId, error) => {
  const refusal = (error as { fatal?: boolean; refusal?: string } | undefined)
    ?.fatal
    ? (error as { refusal?: string }).refusal
    : null;
  if (refusal) {
    connectionSupervisor.set(
      hostId,
      refusal === "unauthorized" ? "unauthorized" : "incompatible",
      error?.message ?? null,
    );
    return;
  }
  connectionSupervisor.report(
    hostId,
    "unreachable",
    error?.message ?? "Relay connection closed.",
  );
});

let started = false;

/**
 * Starts following the page's lifecycle. `probeHome` asks the home host
 * whether this client's credential is still good (a browser client's
 * session); its outcome is reported like any request's.
 */
export const startConnectionRuntime = ({
  probeHome,
}: {
  probeHome: () => Promise<unknown>;
}) => {
  if (started || typeof window === "undefined") return;
  started = true;
  const platform = getClientPlatform();
  if (
    platform.kind === "desktop" &&
    platform.desktop?.hostMode !== "detached"
  ) {
    connectionSupervisor.set(LOCAL_HOST_ID, "ready");
  } else {
    connectionSupervisor.judgeByRequests(LOCAL_HOST_ID);
  }
  connectionRecovery.start({
    lifecycle: createPageLifecycle(),
    probeHome: platform.kind === "web" ? probeHome : undefined,
    watchTransport: platform.kind === "web" ? webRelay.subscribe : undefined,
  });
};
