import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { hostControlRequestSchema } from "@dream/protocol/schemas/host-control.js";
import { canManageHost } from "../host/auth/grants.js";
import { requestGrant, requestPrincipal } from "./shared/grant-guard.js";
import { handleJsonRoute, RouteError } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

// Only paired managers may operate the remote launcher. Local clients use
// the desktop's verified controller or the launch-token shutdown route.
const isManager = (c) =>
  requestPrincipal(c).kind === "session" && canManageHost(requestGrant(c));

export function registerHostControlRoutes(app, { getHostInfo, hostControl }) {
  registerRoute(app, HOST_ROUTES.hostStatus, (c) => {
    const { version, hostProtocolVersion, workload } = getHostInfo();
    const { instanceId, startedAt, lifecycle } = hostControl;
    return c.json({
      instanceId,
      startedAt,
      idleTimeout: lifecycle?.idleTimeout,
      protocol: hostProtocolVersion,
      version,
      workload,
      manager: isManager(c),
      controllable: Boolean(lifecycle?.request),
    });
  });

  registerRoute(app, HOST_ROUTES.controlHost, (c) =>
    handleJsonRoute(c, hostControlRequestSchema, ({ action, instanceId }) => {
      if (!isManager(c))
        throw new RouteError("Requires a paired manager.", 403);
      if (instanceId !== hostControl.instanceId)
        throw new RouteError(
          "The host changed. Check its status and try again.",
          409,
        );
      if (!hostControl.lifecycle?.request?.(action))
        throw new RouteError("Host controls are unavailable.", 409);
      return { accepted: true };
    }),
  );
}
