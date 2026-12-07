// The host command line's remote-access commands: what a headless machine
// uses instead of the desktop's Remote access settings. Each talks to the
// running host daemon's local API with the launch token from its private
// run record (run-directory.js), so only this machine's user can run them.
//
//   remote [status]                  is remote access on, and where
//   remote on [--tailscale] [--https-port n]
//   remote on --cloudflare --origin https://...
//                                    reach it through the user's own
//                                    cloudflared (`--external` is accepted
//                                    and has no effect)
//   remote off                       stop serving paired devices
//   remote check                     check the setup again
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

const DEFAULT_RELAY_URL =
  process.env.DREAM_RELAY_URL || "https://app.dreamide.dev";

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

const describeAccess = (status) => {
  const { phase, address, lockedBy } = readRemoteAccess(status);
  const lines = [];
  if (status.mode === "relay") {
    if (phase === "off") {
      lines.push("Remote access is off.");
      if (status.userEmail) lines.push(`Signed in as ${status.userEmail}.`);
    } else {
      lines.push(
        phase === "ready"
          ? `Remote access is on (connected to ${status.relayUrl}).`
          : phase === "checking"
            ? `Connecting to ${status.relayUrl ?? "Dream Relay"}…`
            : `Remote access is on, not connected to ${status.relayUrl ?? "Dream Relay"}.`,
      );
      if (status.userEmail) lines.push(`Account: ${status.userEmail}`);
      if (status.webUrl) lines.push(`Open on Web: ${status.webUrl}`);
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
 *   values: Record<string, any>,
 *   record: { port: number, token: string } | null,
 *   print: (line: string) => void,
 *   write: (value: unknown) => void,
 * }} options
 */
export async function runRemoteCommand({
  name,
  args,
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
    case "login": {
      const relayUrl = String(values.relay || DEFAULT_RELAY_URL).replace(
        /\/+$/,
        "",
      );
      const machineName = String(values.name || os.hostname()).trim();
      const hostInfoRes = await fetch(
        `http://127.0.0.1:${record.port}${HOST_ROUTES.hostInfo.path}`,
        { headers: { [API_SESSION_TOKEN_HEADER]: record.token } },
      );
      if (!hostInfoRes.ok) {
        print("Could not read host identity from the running daemon.");
        return 1;
      }
      const hostInfo = await hostInfoRes.json();
      const started = await fetch(`${relayUrl}/relay/auth/device/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: machineName }),
      });
      if (!started.ok) {
        print(
          `Could not start relay login at ${relayUrl} (${started.status}).`,
        );
        return 1;
      }
      const device = await started.json();
      print(`Open ${device.verificationUrl}`);
      print(`Confirm code: ${device.userCode}`);
      print("Waiting for browser sign-in…");
      const deadline = Date.parse(device.expiresAt);
      const intervalMs = Number(device.intervalMs) || 1500;
      let approved = null;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, intervalMs));
        const pollRes = await fetch(`${relayUrl}/relay/auth/device/poll`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ deviceCode: device.deviceCode }),
        });
        if (pollRes.status === 410) {
          print("Login code expired. Run `dream-host login` again.");
          return 1;
        }
        const poll = await pollRes.json();
        if (poll.status === "approved") {
          approved = poll;
          break;
        }
      }
      if (!approved) {
        print("Login timed out.");
        return 1;
      }
      const regRes = await fetch(`${relayUrl}/relay/machines/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${approved.token}`,
        },
        body: JSON.stringify({
          machineId: hostInfo.hostId,
          name: machineName,
          platform: hostInfo.platform ?? process.platform,
          publicKey: hostInfo.publicKey,
          fingerprint: hostInfo.fingerprint,
          version: hostInfo.version ?? null,
        }),
      });
      if (!regRes.ok) {
        const msg = await regRes.text().catch(() => "");
        print(`Could not register machine: ${msg || regRes.status}`);
        return 1;
      }
      const registered = await regRes.json();
      const status = await call(HOST_ROUTES.remoteAccessEnable, {
        mode: "relay",
        relayUrl,
        machineToken: registered.machineToken,
        machineName,
        userEmail: approved.user.email,
      });
      show(status, describeAccess(status));
      return readRemoteAccess(status).phase === "ready" ? 0 : 1;
    }

    case "remote": {
      const action = args[0] ?? "status";
      let status;
      if (action === "status") status = await call(HOST_ROUTES.remoteAccess);
      else if (action === "check")
        status = await call(HOST_ROUTES.remoteAccessCheck);
      else if (action === "off")
        status = await call(HOST_ROUTES.remoteAccessDisable);
      else if (action === "on") {
        status = await call(HOST_ROUTES.remoteAccessEnable, {
          mode: "relay",
          ...(values.relay ? { relayUrl: String(values.relay) } : {}),
          ...(values.name ? { machineName: String(values.name) } : {}),
        });
      } else {
        print("Usage: dream-host remote [status|on|off|check]");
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
  "login",
  "remote",
  "pair",
  "devices",
  "revoke",
  "token",
]);
