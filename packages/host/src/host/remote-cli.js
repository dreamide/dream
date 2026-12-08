// The host command line's remote-access commands: what a headless machine
// uses instead of the desktop's Remote access settings. Each talks to the
// running host daemon's local API with the launch token from its private
// run record (run-directory.js), so only this machine's user can run them.
//
//   remote [status]                  is remote access on, and where
//   remote on [--relay url] [--key key] [--name name]
//                                    connect this host to your personal relay
//                                    (DREAM_RELAY_URL and DREAM_RELAY_KEY are
//                                    read from env when flags are omitted; if
//                                    already registered, `remote on` alone
//                                    reconnects with the saved machine token)
//   remote off                       stop the outbound relay connection
//   remote check                     retry connecting to the relay
//   pair [--scopes view,operate] [--name name]
//                                    a pairing code: entered with this
//                                    host's address on the other computer,
//                                    it pairs it at once
//   pair --app [grant flags]         a pairing code an app exchanges for
//                                    an App token with that Grant
//   devices                          paired devices
//   revoke <sessionId>               end a device's access
//   token create [grant flags]       an App token, printed once
//   token list                       App tokens
//   token revoke <tokenId>           end an App token, closing its streams
//
// Grant flags (host/auth/grants.js): --name, --scopes view,operate,
// --reach all|own|<projectId,...>, --ceiling ask|auto-accept-edits|
// full-access, --origins https://app.example.com,..., --expires <ISO date>.
// Left out, a token gets operate, its own Projects and auto-accept-edits.
//
// `--json` prints the host's answer as one JSON line instead.

import os from "node:os";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { readRemoteAccess } from "@dream/protocol/remote-access-view.js";
import { API_SESSION_TOKEN_HEADER } from "../api/shared/session-token.js";
import { normalizeRelayUrl } from "./relay-client.js";

const SCOPES = new Set(["view", "operate", "manage"]);

/** The scopes a flag names, or null when it names one that is not. */
const scopesOf = (value, fallback) => {
  const scopes = String(value ?? fallback)
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean);
  return scopes.length > 0 && scopes.every((scope) => SCOPES.has(scope))
    ? scopes
    : null;
};

/** An App token's Grant, from the Grant flags; only what was given. */
const grantFlags = (values) => ({
  ...(values.name ? { name: values.name } : {}),
  ...(values.ceiling ? { ceiling: values.ceiling } : {}),
  ...(values.expires ? { expiresAt: values.expires } : {}),
  ...(values.origins
    ? {
        origins: String(values.origins)
          .split(",")
          .map((origin) => origin.trim())
          .filter(Boolean),
      }
    : {}),
  ...(values.reach
    ? {
        reach:
          values.reach === "all" || values.reach === "own"
            ? values.reach
            : String(values.reach)
                .split(",")
                .map((id) => id.trim())
                .filter(Boolean),
      }
    : {}),
});

/** One line about an App token. */
const describeToken = (token) => {
  const reach =
    token.reach.mode === "projects"
      ? token.reach.projectIds.join(",")
      : token.reach.mode;
  return `${token.id}  “${token.name}”  ${token.scopes.join(",")}  reach ${reach}  ceiling ${token.ceiling}${token.origins.length ? `  origins ${token.origins.join(",")}` : ""}  last used ${token.lastUsedAt ?? "never"}${token.expiresAt ? `  expires ${token.expiresAt}` : ""}`;
};

/** The running daemon's local API, as a caller. */
const connect =
  (record) =>
  async (route, body = {}) => {
    const response = await fetch(
      `http://127.0.0.1:${record.port}${route.path}`,
      {
        body: JSON.stringify(body),
        headers: {
          "content-type": "application/json",
          [API_SESSION_TOKEN_HEADER]: record.token,
        },
        method: route.method,
        signal: AbortSignal.timeout(180_000),
      },
    );
    if (!response.ok) {
      const reason = (await response.text().catch(() => "")).trim();
      throw new Error(reason || `The host answered ${response.status}.`);
    }
    return response.json();
  };

const readLocalHostInfo = async (record) => {
  const response = await fetch(
    `http://127.0.0.1:${record.port}${HOST_ROUTES.hostInfo.path}`,
    {
      headers: { [API_SESSION_TOKEN_HEADER]: record.token },
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Could not read host identity from the running daemon (${response.status}).`,
    );
  }
  return response.json();
};

const isLoopbackHost = (hostname) =>
  hostname === "localhost" ||
  hostname === "127.0.0.1" ||
  hostname === "::1" ||
  hostname === "[::1]";

const isAllowedRelayOrigin = (origin) => {
  try {
    const url = new URL(origin);
    return url.protocol === "https:" || isLoopbackHost(url.hostname);
  } catch {
    return false;
  }
};

const sanitizeRelayDetail = (text) =>
  Array.from(String(text ?? ""), (ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f ? " " : ch;
  })
    .join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

const registerWithRelay = async ({
  relayUrl,
  apiKey,
  hostInfo,
  machineName,
}) => {
  let response;
  try {
    response = await fetch(`${relayUrl}/relay/machines/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        machineId: hostInfo.hostId,
        name: machineName,
        platform: hostInfo.platform ?? process.platform,
        publicKey: hostInfo.publicKey,
        fingerprint: hostInfo.fingerprint,
        version: hostInfo.version ?? null,
      }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    throw new Error(
      `Could not reach relay at ${relayUrl}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `Relay rejected the API key (${response.status}). Check --key or DREAM_RELAY_KEY.`,
    );
  }
  if (!response.ok) {
    const raw = (await response.text().catch(() => "")).trim();
    let detail = raw;
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.error === "string" && parsed.error.trim()) {
        detail = parsed.error.trim();
      }
    } catch {
      // Plain text error.
    }
    const safeDetail = sanitizeRelayDetail(detail);
    throw new Error(
      `Could not register host with relay at ${relayUrl}: ${safeDetail || `HTTP ${response.status}`}`,
    );
  }
  let registered;
  try {
    registered = await response.json();
  } catch {
    throw new Error("Relay returned an invalid response.");
  }
  if (
    !registered ||
    typeof registered.machineToken !== "string" ||
    !registered.machineToken.trim()
  ) {
    throw new Error("Relay did not return a machine token.");
  }
  return registered.machineToken.trim();
};

const describeAccess = (status) => {
  const { phase, address, lockedBy } = readRemoteAccess(status);
  const lines = [];
  if (status.mode === "relay") {
    if (phase === "off") {
      lines.push("Remote access is off.");
    } else {
      lines.push(
        phase === "ready"
          ? `Remote access is on (connected to ${status.relayUrl}).`
          : phase === "checking"
            ? `Connecting to ${status.relayUrl ?? "relay"}…`
            : `Remote access is on, not connected to ${status.relayUrl ?? "relay"}.`,
      );
      if (status.webUrl) lines.push(`Open on web: ${status.webUrl}`);
    }
    if (status.problem) {
      const label = status.problem.refused ? "Not changed" : "Problem";
      lines.push(`${label}: ${status.problem.message}`);
    }
    return lines;
  }
  if (phase === "off") {
    lines.push("Remote access is off.");
  } else {
    const via = lockedBy
      ? `your reverse proxy (set by ${lockedBy.join(", ")} when the host started)`
      : status.mode;
    lines.push(`Remote access is on, through ${via}.`);
    if (phase === "ready") lines.push(`Ready at ${address}`);
    else if (phase === "checking")
      lines.push(`Checking${address ? ` ${address}` : ""}.`);
  }
  if (status.problem) {
    const label = status.problem.refused
      ? "Not changed"
      : phase === "off"
        ? "Problem"
        : "Not ready";
    lines.push(`${label}: ${status.problem.message}`);
    if (status.problem.url) lines.push(`  ${status.problem.url}`);
  }
  return lines;
};

/**
 * Runs one remote-access command against the daemon described by `record`
 * (or tells the user to start one). Resolves with the exit code.
 * @param {{
 *   name: string,
 *   args: string[],
 *   env?: NodeJS.ProcessEnv,
 *   values: Record<string, any>,
 *   record: { port: number, token: string } | null,
 *   print: (line: string) => void,
 *   write: (value: unknown) => void,
 * }} options
 */
export async function runRemoteCommand({
  name,
  args,
  env = process.env,
  values,
  record,
  print,
  write,
}) {
  if (!record) {
    print(
      "No Dream host is running here. Start one with `dream-host ensure --idle-timeout 0`.",
    );
    return 3;
  }
  const call = connect(record);
  const json = Boolean(values.json);
  const show = (value, lines) => {
    if (json) write(value);
    else for (const line of lines) print(line);
  };

  switch (name) {
    case "remote": {
      const action = args[0] ?? "status";
      let status;
      if (action === "status") status = await call(HOST_ROUTES.remoteAccess);
      else if (action === "check")
        status = await call(HOST_ROUTES.remoteAccessCheck);
      else if (action === "off")
        status = await call(HOST_ROUTES.remoteAccessDisable);
      else if (action === "on") {
        const current = await call(HOST_ROUTES.remoteAccess);
        const explicitRelay =
          typeof values.relay === "string" && values.relay.trim()
            ? values.relay.trim()
            : "";
        const explicitKey =
          typeof values.key === "string" && values.key.trim()
            ? values.key.trim()
            : "";
        const envRelay =
          typeof env.DREAM_RELAY_URL === "string" && env.DREAM_RELAY_URL.trim()
            ? env.DREAM_RELAY_URL.trim()
            : "";
        const envKey =
          typeof env.DREAM_RELAY_KEY === "string" && env.DREAM_RELAY_KEY.trim()
            ? env.DREAM_RELAY_KEY.trim()
            : "";
        const machineName =
          typeof values.name === "string" && values.name.trim()
            ? values.name.trim()
            : "";

        const wantsRegister =
          Boolean(explicitRelay || explicitKey) || !current.configured;

        if (!wantsRegister) {
          const envOrigin = envRelay ? normalizeRelayUrl(envRelay) : null;
          if (envOrigin && current.relayUrl && envOrigin !== current.relayUrl) {
            print(
              `Using saved relay ${current.relayUrl}; pass --relay to switch relays.`,
            );
          }
          status = await call(HOST_ROUTES.remoteAccessEnable, {
            mode: "relay",
            ...(machineName ? { machineName } : {}),
          });
        } else {
          const rawRelayUrl = explicitRelay || envRelay || current.relayUrl;
          if (!rawRelayUrl) {
            print(
              "Relay URL is required. Pass --relay <url> or set DREAM_RELAY_URL (for example, https://relay.example.com).",
            );
            return 2;
          }
          const relayUrl = normalizeRelayUrl(rawRelayUrl);
          if (!relayUrl) {
            print(
              `Invalid relay URL "${rawRelayUrl}". Use an https:// URL without credentials (http:// is allowed only for localhost/loopback).`,
            );
            return 2;
          }
          if (!isAllowedRelayOrigin(relayUrl)) {
            print(
              `Refusing to send relay API key over plain HTTP to "${relayUrl}". Use https:// (http:// is allowed only for localhost/loopback).`,
            );
            return 2;
          }
          const apiKey = explicitKey || envKey;
          if (!apiKey) {
            print(
              "Relay API key is required. Pass --key <key> or set DREAM_RELAY_KEY (prefer DREAM_RELAY_KEY so it stays out of shell history).",
            );
            return 2;
          }

          const resolvedName =
            machineName || current.machineName || os.hostname();
          let machineToken;
          try {
            const hostInfo = await readLocalHostInfo(record);
            machineToken = await registerWithRelay({
              relayUrl,
              apiKey,
              hostInfo,
              machineName: resolvedName,
            });
          } catch (error) {
            print(error instanceof Error ? error.message : String(error));
            return 1;
          }
          status = await call(HOST_ROUTES.remoteAccessEnable, {
            mode: "relay",
            relayUrl,
            machineToken,
            machineName: resolvedName,
          });
        }
      } else {
        print(
          "Usage: dream-host remote [status|on [--relay <url>] [--key <key>] [--name <name>]|off|check]",
        );
        return 2;
      }
      show(status, describeAccess(status));
      const { phase } = readRemoteAccess(status);
      if (action === "on")
        return phase !== "ready" || status.problem?.refused ? 1 : 0;
      if (action === "off") return phase !== "off" || status.problem ? 1 : 0;
      return 0;
    }

    case "pair": {
      const scopes = scopesOf(values.scopes, "view,operate");
      if (!scopes) {
        print("--scopes takes view, operate and manage, comma separated.");
        return 2;
      }
      const access = await call(HOST_ROUTES.remoteAccess);
      const { name: appName, ...appGrant } = grantFlags(values);
      const pairing = await call(HOST_ROUTES.remotePairingCreate, {
        ...(values.name && !values.app ? { deviceName: values.name } : {}),
        ...(values.app
          ? { app: { ...appGrant, ...(appName ? { name: appName } : {}) } }
          : {}),
        scopes,
      });
      // Only a verified public address is offered as where to pair.
      const view = readRemoteAccess(access);
      const address = view.phase === "ready" ? view.address : null;
      const lines = [`Pairing code: ${pairing.code}`];
      lines.push(
        address
          ? `Enter it with this host's address, ${address}, on the other computer.`
          : "Remote access is not ready, so the other computer cannot reach this host yet. Run `dream-host remote on` first.",
        `Grants ${scopes.join(", ")}; expires at ${pairing.expiresAt}; works once.`,
      );
      show({ ...pairing, address }, lines);
      return 0;
    }

    case "token": {
      const action = args[0] ?? "list";
      if (action === "create") {
        const scopes = values.scopes ? scopesOf(values.scopes) : undefined;
        if (scopes === null) {
          print("--scopes takes view, operate and manage, comma separated.");
          return 2;
        }
        const created = await call(HOST_ROUTES.appTokenCreate, {
          ...grantFlags(values),
          ...(scopes ? { scopes } : {}),
        });
        show(created, [
          `App token: ${created.token}`,
          describeToken(created.appToken),
          "It is shown once: keep it where the app reads it.",
        ]);
        return 0;
      }
      if (action === "list") {
        const { tokens } = await call(HOST_ROUTES.appTokens);
        const live = tokens.filter(
          (token) =>
            !token.revokedAt &&
            !(token.expiresAt && Date.parse(token.expiresAt) <= Date.now()),
        );
        show(
          tokens,
          live.length === 0 ? ["No App token."] : live.map(describeToken),
        );
        return 0;
      }
      if (action === "revoke" && args[1]) {
        const { appToken } = await call(HOST_ROUTES.appTokenRevoke, {
          tokenId: args[1],
        });
        show(appToken, [`Revoked “${appToken.name}”.`]);
        return 0;
      }
      print(
        "Usage: dream-host token create [--name n] [--scopes ...] [--reach all|own|ids] [--ceiling mode] [--origins ...] [--expires date] | list | revoke <tokenId>",
      );
      return 2;
    }

    case "devices": {
      const { sessions } = await call(HOST_ROUTES.remoteSessions);
      const live = sessions.filter((session) => !session.revokedAt);
      show(
        sessions,
        live.length === 0
          ? ["No device is paired."]
          : live.map(
              (session) =>
                `${session.id}  “${session.deviceName}”  ${session.clientKind}  ${session.scopes.join(",")}  last used ${session.lastUsedAt}`,
            ),
      );
      return 0;
    }

    case "revoke": {
      const sessionId = args[0];
      if (!sessionId) {
        print("Usage: dream-host revoke <sessionId>");
        return 2;
      }
      const { session } = await call(HOST_ROUTES.remoteSessionRevoke, {
        sessionId,
      });
      show(session, [`Revoked “${session.deviceName}”.`]);
      return 0;
    }

    default:
      return 2;
  }
}

export const REMOTE_COMMANDS = Object.freeze([
  "remote",
  "pair",
  "devices",
  "revoke",
  "token",
]);
