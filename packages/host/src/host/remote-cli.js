// These commands use the running Host’s loopback API and private launch token.
//
//   remote [status]                  is remote access on, and where
//   remote check                     check the configured direct origin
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

import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { callLocalHostRoute } from "./local-api.js";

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
  (route, body = {}) =>
    callLocalHostRoute({
      port: record.port,
      token: record.token,
      route,
      body,
      timeoutMs: 180_000,
    });

const describeAccess = (status) => {
  const { phase, address, lockedBy } = status;
  const lines = [];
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
    const label = "Not ready";
    lines.push(`${label}: ${status.problem.message}`);
    if (status.problem.url) lines.push(`  ${status.problem.url}`);
  }
  return lines;
};

/** Where to enter a pairing code, or why this host has no address for it. */
const describePairingAddress = ({ phase, address, problem }) => {
  if (phase === "ready")
    return [
      `Enter it with this host's address, ${address}, on the other computer.`,
    ];
  if (phase === "off")
    return [
      "Remote access is off, so another computer cannot reach this host. Start the Host with --remote-port and --remote-origin.",
    ];
  return [
    `This host could not confirm its public address: ${problem?.message ?? "the check did not finish."}`,
    "If the other computer already reaches this host there, the code still works.",
  ];
};

async function runPair({ values, call, print, show }) {
  const scopes = scopesOf(values.scopes, "view,operate");
  if (!scopes) {
    print("--scopes takes view, operate and manage, comma separated.");
    return 2;
  }
  // The host checks its address when it starts, often before its tunnel is up,
  // so an old failure is checked again before it is reported.
  let access = await call(HOST_ROUTES.remoteAccess);
  if (access.enabled && !access.ready)
    access = await call(HOST_ROUTES.remoteAccessCheck);
  const { name: appName, ...appGrant } = grantFlags(values);
  const pairing = await call(HOST_ROUTES.remotePairingCreate, {
    ...(values.name && !values.app ? { deviceName: values.name } : {}),
    ...(values.app
      ? { app: { ...appGrant, ...(appName ? { name: appName } : {}) } }
      : {}),
    scopes,
  });
  // Only a verified public address is offered as where to pair.
  const address = access.phase === "ready" ? access.address : null;
  show({ ...pairing, address }, [
    `Pairing code: ${pairing.code}`,
    ...describePairingAddress(access),
    `Grants ${scopes.join(", ")}; expires at ${pairing.expiresAt}; works once.`,
  ]);
  return 0;
}

async function runToken({ args, values, call, print, show }) {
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

async function runDevices({ call, show }) {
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

async function runRevoke({ args, call, print, show }) {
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
  if (
    name === "remote" &&
    (args.length > 1 || !["status", "check"].includes(args[0] ?? "status"))
  ) {
    print(
      "Dream Relay has been retired. Use --remote-port and --remote-origin behind your own HTTPS proxy. Use dream-host remote status or check to inspect direct access.",
    );
    return 2;
  }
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
      const status = await call(
        args[0] === "check"
          ? HOST_ROUTES.remoteAccessCheck
          : HOST_ROUTES.remoteAccess,
      );
      show(status, describeAccess(status));
      return args[0] === "check" && !status.ready ? 1 : 0;
    }
    case "pair":
      return runPair({ values, call, print, show });
    case "token":
      return runToken({ args, values, call, print, show });
    case "devices":
      return runDevices({ call, show });
    case "revoke":
      return runRevoke({ args, call, print, show });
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
