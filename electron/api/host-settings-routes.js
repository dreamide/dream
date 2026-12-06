// The Host settings routes (host/host-settings.js): read them, change them,
// and the desktop's one-time import of its own. Reading needs `view`; secret
// values are given only to a caller that may `manage` the Host, which
// changing them needs too.
import { z } from "zod";
import { LOCAL_PRINCIPAL } from "../host/auth/host-auth.js";
import { hasScope } from "../host/auth/scopes.js";
import { HOST_ROUTES } from "../shared/host-routes.js";
import { mcpServerConfigSchema } from "./chat/schema.js";
import { handleJsonRoute } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

/** The most MCP servers a Host keeps. */
const MCP_SERVERS_MAX = 100;

export const hostSettingsWriteSchema = z.object({
  /** Host settings by name (shared/host-settings.js); others are kept. */
  settings: z.record(z.string(), z.unknown()).optional(),
  /** Every MCP server, in order, secrets included: the list replaces the Host's. */
  mcpServers: z
    .array(mcpServerConfigSchema)
    .max(MCP_SERVERS_MAX)
    .superRefine((servers, context) => {
      const ids = new Set();
      const names = new Set();
      servers.forEach((server, index) => {
        if (ids.has(server.id))
          context.addIssue({
            code: "custom",
            message: `Two MCP servers have the id ${server.id}.`,
            path: [index, "id"],
          });
        if (names.has(server.name))
          context.addIssue({
            code: "custom",
            message: `Two MCP servers are named ${server.name}.`,
            path: [index, "name"],
          });
        ids.add(server.id);
        names.add(server.name);
      });
    })
    .optional(),
  /** The client that made the change, named in its catalog event. */
  origin: z.string().max(200).nullable().optional(),
});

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
