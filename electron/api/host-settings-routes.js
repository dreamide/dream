// The Host settings routes (host/host-settings.js): read them, change them,
// and the desktop's one-time import of its own. Reading needs `view`; secret
// values are given only to a caller that may `manage` the Host, which
// changing them needs too.

import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { hostSettingsWriteSchema } from "@dream/protocol/schemas/host-settings.js";
import { hasScope } from "@dream/protocol/scopes.js";
import { z } from "zod";
import { LOCAL_PRINCIPAL } from "../host/auth/host-auth.js";
import { handleJsonRoute } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

const mayManage = (c) =>
  hasScope((c.get("principal") ?? LOCAL_PRINCIPAL).scopes ?? [], "manage");

/**
 * @param {import("hono").Hono} app
 * @param {ReturnType<typeof import("../host/host-settings.js").createHostSettings>} hostSettings
 */
export const registerHostSettingsRoutes = (app, hostSettings) => {
  registerRoute(app, HOST_ROUTES.hostSettings, (c) =>
    handleJsonRoute(
      c,
      z.object({}).passthrough(),
      () => hostSettings.read({ secrets: mayManage(c) }),
      { missingBody: {} },
    ),
  );
  registerRoute(app, HOST_ROUTES.updateHostSettings, (c) =>
    handleJsonRoute(c, hostSettingsWriteSchema, async (change) => {
      await hostSettings.update(change, { origin: change.origin ?? null });
      return hostSettings.read({ secrets: mayManage(c) });
    }),
  );
  registerRoute(app, HOST_ROUTES.importHostSettings, (c) =>
    handleJsonRoute(c, hostSettingsWriteSchema, (change) =>
      hostSettings.importOnce(change, { origin: change.origin ?? null }),
    ),
  );
};
