// A change to the Host settings and its MCP servers.
import { z } from "zod";
import { mcpServerConfigSchema } from "./chat.js";

/** The most MCP servers a Host keeps. */
const MCP_SERVERS_MAX = 100;

export const hostSettingsWriteSchema = z.object({
  /** Host settings by name (@dream/protocol/host-settings.js); others are kept. */
  settings: z.record(z.string(), z.unknown()).optional(),
  /** Remove only the named overrides before applying settings. */
  inherit: z.array(z.string().max(100)).max(100).optional(),
  /** Reject replacement if another edit has changed this list. */
  expectedMcpRevision: z.string().max(100).optional(),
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
