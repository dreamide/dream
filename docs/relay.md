# Personal relay

Dream is a standalone end-user product and does not operate a public relay
service. Remote access is completely optional: local Dream works without a
relay or any remote server.

When you want to reach your `dream-host` instances across networks—from a
browser, another Dream desktop, or a bespoke client—deploy one private
`@dream/relay` instance of your own.

## How it works

1. **Single-owner API key (`DREAM_RELAY_KEY`)**: The relay server requires a
   secret key (`>= 24` non-whitespace characters) set in `DREAM_RELAY_KEY`.
   There are no user accounts, passwords, or public sign-up endpoints.
   Treat `DREAM_RELAY_KEY` like an SSH private key: anyone who holds it can
   reach every host connected to that relay as that host's OS user.
2. **Outbound host connections (`/relay/ws/host`)**: Each `dream-host` you own
   registers once with the relay using `DREAM_RELAY_KEY` to receive a
   per-machine `machineToken`, then keeps a persistent outbound WebSocket open.
   No inbound ports or tunnels are needed on your hosts. Removing a host
   immediately disconnects it and invalidates its `machineToken` without
   rotating `DREAM_RELAY_KEY`.
3. **End-to-end encryption (`@dream/protocol/relay-mux.js`)**: Clients and hosts
   perform an ephemeral X25519 key exchange authenticated by the host's
   persistent Ed25519 identity key, then wrap all HTTP, SSE, and WebSocket
   traffic in AES-256-GCM frames. When a client pins the host's Ed25519
   fingerprint, the relay only forwards opaque encrypted frames and cannot read
   or tamper with your prompts, code, or terminal output.
4. **Browser client hosting**: The relay serves Dream's built static frontend
   (`dist/`). Opening the relay URL in a browser prompts for `DREAM_RELAY_KEY`
   and exchanges it for a 90-day `HttpOnly; SameSite=Strict` (`Secure` on
   HTTPS) session cookie.

## Quick local test

Requires Node 22.13 or later (for unflagged `node:sqlite`). From the repository
root:

```sh
# 1. Build the static browser client into dist/
pnpm --filter @dream/relay build:web

# 2. Generate a secret key (at least 24 characters) and put it in .env
#    (or export DREAM_RELAY_KEY in your shell)
node -e "console.log('DREAM_RELAY_KEY=' + require('crypto').randomBytes(32).toString('base64url'))" >> .env

# 3. Start the relay on http://127.0.0.1:4100
pnpm --filter @dream/relay start
```

Verify the server is running:

```sh
curl http://127.0.0.1:4100/relay/health
# {"ok":true,"mode":"relay"}
```

## Self-hosting in production

### Environment variables

All configuration is read from the environment (`packages/relay/src/cli.js`).
The CLI also loads `.env` from the current working directory and repository root
if present, without overriding variables already set in the environment:

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DREAM_RELAY_KEY` | Yes | — | Single-owner API key (`>= 24` non-whitespace characters, no control chars). The relay refuses to start if unset or too short. |
| `DREAM_RELAY_HOST` | No | `127.0.0.1` | Bind address for the relay HTTP/WebSocket server. Keep `127.0.0.1` behind a TLS reverse proxy. |
| `DREAM_RELAY_PORT` | No | `4100` | Listen port. |
| `DREAM_RELAY_ORIGIN` | No | `http://<host>:<port>` | Public HTTPS origin (for example `https://relay.example.com`). |
| `DREAM_RELAY_DB` | No | `~/.dream/relay/relay.db` | SQLite database path storing registered hosts and hashed browser session tokens. |
| `DREAM_RELAY_CLIENT_DIR` | No | `<repo>/dist` | Directory containing the built browser client (`pnpm --filter @dream/relay build:web`). |
| `DREAM_RELAY_TRUST_PROXY` | No | `false` | Set to `1` or `true` when running behind a reverse proxy so `X-Forwarded-Proto` and `X-Forwarded-For` are honored for `Secure` cookies and failed-auth rate limiting. |
| `DREAM_RELAY_ALLOW_LEGACY_MERGE` | No | `false` | Only needed when upgrading a legacy multi-user `relay.db` with more than one user into a single-owner database (a backup is written first). |

### Linux systemd service

Prepare the checkout and service user on your server (Node 22.13+):

```sh
sudo useradd --system --no-create-home --shell /usr/sbin/nologin dream-relay
cd /opt/dream
pnpm install --frozen-lockfile
pnpm --filter @dream/relay build:web
```

Generate `DREAM_RELAY_KEY` and write `/etc/dream-relay/env` readable only by
the service (`0600`):

```sh
DREAM_RELAY_KEY=<generate with: node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))">
DREAM_RELAY_HOST=127.0.0.1
DREAM_RELAY_PORT=4100
DREAM_RELAY_ORIGIN=https://relay.example.com
DREAM_RELAY_DB=/var/lib/dream-relay/relay.db
DREAM_RELAY_CLIENT_DIR=/opt/dream/dist
DREAM_RELAY_TRUST_PROXY=1
```

*(The server refuses to start if the placeholder above is left unedited.)*

From the checkout, preview the unit, then install and start it:

```sh
node packages/relay/src/cli.js service install --dry-run
sudo node packages/relay/src/cli.js service install
systemctl status dream-relay
```

The command creates `/etc/systemd/system/dream-relay.service`, reloads
systemd and enables the relay at boot. It uses the Node executable and
checkout from the install command. Both must be accessible to the
`dream-relay` account. The unit reads `/etc/dream-relay/env` at startup
and restarts on failure. The key stays out of the unit.

To stop, disable and remove the service, including the unit from the
previous manual setup guide:

```sh
sudo node packages/relay/src/cli.js service uninstall
```

This keeps the service account, configuration and database. If the
`dream-relay` executable is on your PATH, you can use
`sudo dream-relay service install` and `sudo dream-relay service uninstall`.
The aliases `service add`
and `service remove` work with either invocation.

### TLS reverse proxy

Always terminate HTTPS in front of the relay in production. Dream Desktop and
`dream-host remote on` refuse to send `DREAM_RELAY_KEY` over plain `http://`
except to `localhost` / loopback.

**Caddy** (automatically handles HTTPS, HTTP-to-HTTPS redirect, and WebSocket
upgrades):

```caddy
relay.example.com {
  reverse_proxy 127.0.0.1:4100
}
```

**Nginx**:

```nginx
map $http_upgrade $connection_upgrade {
  default upgrade;
  ""      close;
}

server {
  listen 80;
  server_name relay.example.com;
  return 301 https://$host$request_uri;
}

server {
  listen 443 ssl;
  http2 on;
  server_name relay.example.com;

  # ssl_certificate / ssl_certificate_key ...

  location / {
    proxy_pass http://127.0.0.1:4100;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $connection_upgrade;
    proxy_read_timeout 3600s;
  }
}
```

## Connecting Dream Desktop

1. Open **Settings > Connections**.
2. Under **Hosts**, click **Connect to relay**.
3. Enter your relay URL and API key (`DREAM_RELAY_KEY`). Dream validates
   them and saves the key using Electron's encrypted credential storage.
4. Click **Connect** beside an online host. If you already use SSH for
   that host, both methods appear in the same row.

## Sharing this computer

Open **Manage local host…** beside **Local**. In Dream Host Manager, start
the host if needed. Under **Remote access**, enter a name, relay URL and API
key for the first registration. Choose **Share this computer**. The host
keeps its own machine token and can reconnect without the IDE. Anyone with
the relay API key can run commands on a shared host.

Use **Stop sharing** in Host Manager to take this computer offline on the
relay. You can then **Forget relay** to clear the saved machine token.
Disconnecting the IDE from the relay only signs out that client.

## Connecting from a browser

1. Visit your relay URL (`https://relay.example.com`) or a host's direct link
   (`https://relay.example.com/m/<hostId>`).
2. Enter your relay API key to unlock the browser session.
3. Pick an online host (or jump straight into `/m/<hostId>`). Use **Lock** in
   the Machine Switcher or Settings to revoke the browser cookie and close
   active E2EE tunnels.

## Connecting a headless `dream-host`

On any Linux, macOS, or Windows server running `dream-host`:

```sh
# 1. Start the host daemon if it is not already running
dream-host ensure --idle-timeout 0

# 2. Register and connect via environment variables (keeps the key out of shell history)
DREAM_RELAY_URL=https://relay.example.com \
DREAM_RELAY_KEY="<your DREAM_RELAY_KEY>" \
dream-host remote on --name my-server
```

Once registered, the host saves its `relayUrl` and per-machine `machineToken`
in its data directory (`0600`). You can control it later without passing the
key again:

```sh
dream-host remote status
dream-host remote off
dream-host remote on        # reconnects using the saved machineToken
dream-host remote check     # retries connecting immediately
```

## Connecting a bespoke client

Any program that holds `DREAM_RELAY_KEY` can list your hosts, watch online
presence, and open end-to-end encrypted HTTP/SSE/WebSocket tunnels to any
connected `dream-host` (including its Hub API at `/api/v1/` and MCP endpoint at
`/api/v1/mcp`):

- `GET <relayUrl>/relay/machines` with `Authorization: Bearer <DREAM_RELAY_KEY>`
  lists registered hosts (`id`, `name`, `platform`, `publicKey`, `fingerprint`,
  `online`, `lastSeenAt`).
- `WS <relayWsOrigin>/relay/ws/events` with `Authorization: Bearer <DREAM_RELAY_KEY>`
  streams real-time `machines` and `machine_status` presence events.
- `WS <relayWsOrigin>/relay/ws/client/<machineId>` with
  `Authorization: Bearer <DREAM_RELAY_KEY>` opens a raw relay channel for one
  host, which you wrap with `createRelayClientSession` from
  `@dream/protocol/relay-mux.js` (a workspace package in this repo; run inside
  the workspace or vendor `relay-mux.js` + `relay-crypto.js`).

Requests inside the E2EE tunnel authenticate as the host's operator; to scope
a bespoke client's permissions further, pass an App token header
(`Authorization: Bearer dapp.…`) on individual `/api/v1/` requests. To protect
against a compromised relay substituting a host's identity key, pin
`expectedIdentity.fingerprint` to the fingerprint recorded directly from the
host rather than trusting only what `/relay/machines` returns.

Minimal Node example (run inside the workspace):

```js
import { createRelayClientSession } from "@dream/protocol/relay-mux.js";
import WebSocket from "ws";

const relayUrl = process.env.DREAM_RELAY_URL.replace(/\/+$/, "");
const relayKey = process.env.DREAM_RELAY_KEY;
const headers = { authorization: `Bearer ${relayKey}` };

// 1. Discover online hosts
const { machines } = await fetch(`${relayUrl}/relay/machines`, { headers }).then(
  (r) => r.json(),
);
const host = machines.find((m) => m.online);
if (!host) throw new Error("No online hosts.");

// 2. Open an E2EE tunnel to the selected host
const wsUrl = `${relayUrl.replace(/^http/, "ws")}/relay/ws/client/${encodeURIComponent(host.id)}`;
const ws = new WebSocket(wsUrl, { headers });
await new Promise((resolve, reject) => {
  ws.once("open", resolve);
  ws.once("error", reject);
});

const session = createRelayClientSession({
  machineId: host.id,
  // Pin a fingerprint copied from the host out-of-band to prevent relay MITM.
  expectedIdentity: {
    hostId: host.id,
    publicKey: host.publicKey,
    fingerprint: process.env.DREAM_HOST_FINGERPRINT || host.fingerprint,
  },
  sendFrame: (frame) => ws.send(JSON.stringify(frame)),
});
ws.on("message", (raw) => session.receiveFrame(JSON.parse(String(raw))));
ws.on("close", () => session.close("Relay closed."));

// 3. Call the host's Hub API through the E2EE tunnel
const res = await session.fetch("/api/v1/projects");
console.log(await res.json());

session.close();
ws.close();
```

## Key rotation and revocation

- **Revoking one host**: In Desktop **Settings > Connections > Hosts**, open
  the host's **More** menu and choose **Remove from relay** (or
  `DELETE /relay/machines/<machineId>` with `Authorization: Bearer <DREAM_RELAY_KEY>`).
  Its `/relay/ws/host` socket is closed immediately with code `4401`, and its
  `machineToken` is deleted. Other hosts are unaffected.
- **Rotating `DREAM_RELAY_KEY`**: Update `DREAM_RELAY_KEY` in the relay
  server's environment and restart `@dream/relay`. On startup, all browser
  sessions bound to the previous key are automatically deleted so browsers must
  unlock again with the new key. Already-registered hosts keep working via
  their per-machine `machineToken`. Update the key in Desktop **Settings >
  Connections > Change** and any bespoke clients.
