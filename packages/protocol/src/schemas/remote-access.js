// Requests to the remote access routes: pairing a device or an app, App
// tokens, sessions, and turning remote access on.
import { z } from "zod";
import { CHAT_PERMISSION_MODES } from "../chat-permissions.js";
import { SCOPES } from "../scopes.js";

const deviceFields = {
  clientKind: z.enum(["web", "native"]).default("web"),
  deviceName: z.string().max(200).optional(),
};

export const remotePairCodeRequestSchema = z.object({
  ...deviceFields,
  code: z.string().min(1).max(32),
});
/**
 * The Grant an App token is made with (host/auth/grants.js); anything left
 * out takes the default: `operate`, its own Projects, `auto-accept-edits`.
 */
const appGrantFields = {
  ceiling: z.enum(CHAT_PERMISSION_MODES).optional(),
  expiresAt: z.string().max(64).nullable().optional(),
  name: z.string().max(200).optional(),
  origins: z.array(z.string().max(500)).max(20).optional(),
  reach: z
    .union([
      z.enum(["all", "own"]),
      z.array(z.string().min(1).max(200)).min(1).max(100),
    ])
    .optional(),
};
export const appTokenCreateRequestSchema = z.object({
  ...appGrantFields,
  scopes: z.array(z.enum(SCOPES)).min(1).optional(),
});
export const appTokenRevokeRequestSchema = z.object({
  tokenId: z.string().min(1).max(100),
});
export const remotePairingCreateRequestSchema = z.object({
  /** A pairing for an app: its code redeems for an App token. */
  app: z.object(appGrantFields).optional(),
  deviceName: z.string().max(200).optional(),
  scopes: z.array(z.enum(SCOPES)).min(1).default(["view", "operate"]),
});
export const remoteSessionRevokeRequestSchema = z.object({
  sessionId: z.string().min(1).max(100),
});

export const remoteAccessEnableSchema = z.object({
  httpsPort: z.number().int().min(1).max(65_535).optional(),
  mode: z.enum(["relay", "tailscale", "cloudflare"]).optional(),
  // Ignored: legacy fields kept optional for wire compatibility.
  cloudflareManaged: z.boolean().optional(),
  origin: z.string().max(500).optional(),
  port: z.number().int().min(1).max(65_535).nullable().optional(),
  // Outbound E2EE relay configuration.
  relayUrl: z.string().max(500).optional(),
  machineToken: z.string().max(500).optional(),
  machineName: z.string().max(80).optional(),
  // Ignored: legacy field kept optional for protocol v2 wire compatibility.
  userEmail: z.string().max(200).optional(),
});
