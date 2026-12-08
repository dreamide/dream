# Personal self-hosted relay

Replace the multi-tenant SaaS relay auth model (hardcoded `https://app.dreamide.dev`, open email/password registration, user sessions, and browser device-code login) with a **single-owner, API-key-authenticated personal relay**.

Dream is a standalone end-user product, not a hosted service:

- Remote access is completely optional; local Dream works without any relay.
- Users who want remote access across networks (without Tailscale Serve, `cloudflared`, or per-device pairing codes) deploy one personal `@dream/relay` instance of their own, locked down by an API key.
- Every `dream-host` they own connects outbound to their relay; Dream Desktop, Dream Web, and bespoke clients authenticate to that relay with the API key and reach any connected host over the existing E2EE tunnel (`@dream/protocol/relay-mux.js`).

What we **keep** unchanged:

- Zero-knowledge E2EE wire protocol (`packages/protocol/src/relay-mux.js`, `packages/protocol/src/relay-crypto.js` — ephemeral X25519 + host Ed25519 verification + AES-256-GCM).
- Outbound host WebSocket dispatch directly into Hono / `hostSocket` (`packages/host/src/host/relay-client.js`).
- Per-machine `machineToken` for `/relay/ws/host` so deleting/revoking a single host cuts it off immediately without rotating the master relay API key.
- Independent **SSH hosts** and **App tokens** sections in Settings > Connections.

What we **remove**:

- Hardcoded `https://app.dreamide.dev` default everywhere.
- `users`, `sessions`, and `device_codes` tables in `@dream/relay`.
- Open `POST /relay/auth/register`, `POST /relay/auth/login`, `/relay/auth/device/*`, and `GET /relay/auth/me` endpoints.
- Email/password sign-in/sign-up forms and `/device` approval UI in Desktop and Web.
- Browser device-code `dream-host login` flow.

---

## PRLY-01: Single-owner API-key auth and store simplification in `@dream/relay`

Status: done

Problem and trigger: `@dream/relay` currently exposes a wide-open `POST /relay/auth/register` endpoint with no signup restrictions and models multi-tenant `users`, `sessions`, and `device_codes` tables. Deploying it publicly allows anyone on the internet to create an account and use the server as a free relay.

Scope:

- Owning modules: `packages/relay/src/cli.js`, `packages/relay/src/server.js`, `packages/relay/src/store.js`, `packages/relay/src/hub.js`, and `packages/relay/src/*.test.js`.
- Relay API key configuration:
  - `DREAM_RELAY_KEY` is required (must be at least 24 non-whitespace characters). When unset or too short, `packages/relay/src/cli.js` (and `startRelayServer` unless `relayKey` is explicitly passed in code/tests) refuses to start with a clear error message and non-zero exit code.
  - Verify keys using constant-time comparison (`timingSafeEqual` over SHA-256 digests).
- Auth endpoints (replacing `/relay/auth/register`, `/relay/auth/login`, `/relay/auth/logout`, `/relay/auth/me`, `/relay/auth/device/*`):
  - `GET /relay/auth/status` — returns `{ authenticated: boolean }` (never leaks key material).
  - `POST /relay/auth/unlock` — accepts `{ key }`, verifies the relay API key, and sets an `HttpOnly; SameSite=Lax` (`Secure` on HTTPS) session cookie carrying an HMAC-signed or server-stored browser unlock token (so browser `WebSocket` upgrades authenticate without JS holding the raw key in cookies/URLs).
  - `POST /relay/auth/lock` — clears the browser cookie (and revokes that browser unlock token).
  - Add per-IP rate limiting on failed auth attempts across `/relay/auth/unlock` and bearer-authenticated routes.
- API & WebSocket authentication:
  - `GET /relay/machines`, `POST /relay/machines/register`, `PATCH /relay/machines/:machineId`, `DELETE /relay/machines/:machineId`, `WS /relay/ws/events`, and `WS /relay/ws/client/:machineId` accept either `Authorization: Bearer <relayKey>` (for desktop, CLI, and bespoke clients) or the browser unlock cookie.
  - `WS /relay/ws/host` continues to authenticate each host via its per-machine `machineToken` so individual hosts can be revoked independently.
- Store & hub simplification:
  - Remove `users`, `sessions`, and `device_codes` tables from `store.js`; replace with `machines` (no `user_id` column) and a minimal `browser_sessions` table (for revocable `/relay/auth/unlock` cookies).
  - Remove `userId` partitioning from `hub.js` (all authenticated clients on this relay share visibility into this relay's machines).
  - Add a clean migration/re-init behavior if an old multi-tenant `relay.db` schema is encountered (or bump schema version clearly).
- Excluded: multi-user tenancy, OAuth providers, and per-client scoped relay keys (deferred).

Completion criteria:

- Starting `@dream/relay` with `DREAM_RELAY_KEY` requires that exact key on all client/machine HTTP and WebSocket endpoints; unauthenticated requests return `401`.
- Starting `@dream/relay` without `DREAM_RELAY_KEY` (or with a key shorter than 24 characters) fails fast with an actionable error message and non-zero exit code.
- No public registration, password login, or device-code routes exist (`/relay/auth/register` returns `404`).
- Failed unlock attempts trigger `429` after the rate-limit threshold.
- Deleting a machine immediately disconnects its `/relay/ws/host` socket and invalidates its `machineToken` without affecting other hosts or the master `DREAM_RELAY_KEY`.
- Bespoke clients can list machines (`GET /relay/machines`), observe presence (`WS /relay/ws/events`), and open E2EE tunnels (`WS /relay/ws/client/:machineId`) using only `Authorization: Bearer <relayKey>`.
- All `@dream/relay` unit and end-to-end tunnel tests pass.

Validation: `pnpm --filter @dream/relay test`, `pnpm typecheck`, `pnpm lint`.

Remaining/deferred: per-client / read-only relay API keys; multi-user team tenancy.

Recovery: `docs/architecture/tasks/personal-relay.md`, `PRLY-01`, status `proposed`.

---

## PRLY-02: Remove `app.dreamide.dev` default and simplify Desktop Relay config & IPC

Status: proposed

Problem and trigger: `electron/connections/relay-account.js` hardcodes `https://app.dreamide.dev` as `DEFAULT_RELAY_URL` and models a SaaS user account (`email`, `password`, `mode: "login" | "register"`, `user`).

Scope:

- Owning modules: `electron/connections/relay-account.js` (rename or refactor to `relay-config.js`), `electron/connections/relay-route.js`, `electron/desktop-handlers.js`, `electron/main.js`, `packages/desktop-shared/src/desktop-channels.js`, `src/types/ide.ts`.
- Remove `https://app.dreamide.dev` default everywhere; `relayUrl` defaults to `process.env.DREAM_RELAY_URL || ""`.
- Store `{ version: 2, relayUrl, apiKey }` encrypted with Electron `safeStorage` (never sending `apiKey` over IPC to the renderer).
- Update `getAccount` / `login` / `logout` to relay-connection semantics:
  - `relayGetConfig()` → `{ configured: boolean, relayUrl: string }` (no `user` object).
  - `relayConnect({ relayUrl, apiKey })` → normalizes `relayUrl` (required, non-empty `http://` or `https://`), validates credentials against `GET <relayUrl>/relay/machines` with `Authorization: Bearer <apiKey>`, and persists on success (surfaces a clear error on unreachable host or `401` invalid key).
  - `relayDisconnect()` → clears stored `{ relayUrl, apiKey }` and disconnects this machine from the relay if enabled.
  - Keep `relayListMachines`, `relayEnableThisMachine`, `relayDisableThisMachine`, `relayRenameMachine`, `relayDeleteMachine`, updated to authenticate with `Authorization: Bearer <apiKey>`.
- Update `electron/connections/relay-route.js` to attach `Authorization: Bearer <apiKey>` and drop user-session expiry copy ("Your Dream Relay session expired" → "Relay rejected your API key. Check your relay settings.").
- Remove `RelayUserInfo` and `userId` from `RelayMachineInfo` in `src/types/ide.ts`.
- Excluded: changing SSH routes, HTTPS pairing routes, or App tokens.

Completion criteria:

- Zero occurrences of `app.dreamide.dev` remain in `electron/`, `packages/`, or `src/`.
- `relayConnect` rejects empty URLs, invalid schemes, unreachable servers, and wrong API keys without persisting bad config.
- Stored `apiKey` never crosses IPC to the renderer.
- Existing `desktop-handlers` and relay route tests are updated and pass.

Validation: `pnpm test`, `pnpm typecheck`, `pnpm lint`.

Remaining/deferred: supporting multiple simultaneous relay servers from one desktop (single relay per desktop for now).

Recovery: `docs/architecture/tasks/personal-relay.md`, `PRLY-02`, status `proposed`.

---

## PRLY-03: Redesign Desktop Settings > Connections > Remote access UI

Status: proposed

Problem and trigger: `src/components/ide/settings/remote-access-section.tsx` currently shows a SaaS "Sign in / Create account" workflow, hides the relay server URL behind a "Custom relay server" link, and displays email/password fields.

Scope:

- Owning modules: `src/components/ide/settings/remote-access-section.tsx` and `src/i18n/messages/*.json`.
- Unconfigured state:
  - Clear description stating that Dream Relay is an optional self-hosted server you run to reach your `dream-host` instances from the web or another desktop.
  - Single **Connect to relay** button opening a 2-field dialog:
    1. **Relay URL** (visible by default, required, e.g. placeholder `https://relay.example.com`)
    2. **API key** (password-masked input, required)
  - No "Sign in", "Create account", email, password, or "Custom relay server" toggle.
- Connected state:
  - Shows connected **Relay URL**, refresh icon, and **Disconnect** button.
  - Shows **Share this computer** toggle (enables/disables this machine's outbound relay connection) + copyable web URL + **Open on Web** button when ready.
  - Shows **Other hosts on this relay** list (auto-discovered machines registered on the same relay) with online status dot, 1-click **Connect / Disconnect**, and **Remove** button.
- Update locale keys in `src/i18n/messages/en.json` and mirror updates in all other locale files under `src/i18n/messages/`.

Completion criteria:

- Opening Settings > Connections shows no account/sign-in language and no `app.dreamide.dev` placeholder.
- Connecting with a valid self-hosted relay URL + API key enables this machine and lists other online hosts on that relay.
- Disconnecting clears the relay config and returns cleanly to the unconfigured state.
- `pnpm typecheck`, `pnpm lint`, and UI/component tests pass.

Validation: `pnpm test`, `pnpm typecheck`, `pnpm lint`, plus visual inspection of Settings > Connections in both unconfigured and connected states.

Remaining/deferred: none.

Recovery: `docs/architecture/tasks/personal-relay.md`, `PRLY-03`, status `proposed`.

---

## PRLY-04: Redesign Browser Client unlock screen and `relay-web` runtime

Status: proposed

Problem and trigger: `src/components/remote/relay-login-screen.tsx` and `src/lib/connections/relay-web.ts` render email/password login, account registration, and `/device?code=...` approval flows.

Scope:

- Owning modules: `src/components/remote/relay-login-screen.tsx`, `src/lib/connections/relay-web.ts`, `src/App.tsx`.
- Remove email/password login, registration mode, `user` state, and `/device` approval UI and route handling.
- Update `webRelay.bootstrap()` to call `GET /relay/auth/status`; when `authenticated: true`, fetch `GET /relay/machines` and start presence (`WS /relay/ws/events`).
- Replace the login form in `RelayLoginScreen` (renamed if appropriate, e.g. `RelayUnlockScreen`) with a single **API key** input submitting to `POST /relay/auth/unlock`, plus a **Lock** / **Disconnect** button (`POST /relay/auth/lock`) on the machine picker and in Settings.
- Keep `/m/:machineId` deep-linking and E2EE `createRelayClientSession` tunneling unchanged.

Completion criteria:

- Opening the relay's web URL in a fresh browser prompts only for the relay API key.
- Entering the valid API key sets the HttpOnly cookie, loads connected hosts, and opens an E2EE session to the selected host (or `/m/:machineId` directly).
- Entering an invalid key displays a clear error without authenticating.
- Locking clears the cookie, closes active E2EE tunnels and presence sockets, and returns to the API key prompt.

Validation: `pnpm test`, `pnpm typecheck`, `pnpm lint`, and browser verification against a local `@dream/relay` instance.

Remaining/deferred: none.

Recovery: `docs/architecture/tasks/personal-relay.md`, `PRLY-04`, status `proposed`.

---

## PRLY-05: Simplify headless `dream-host` CLI and host relay protocol fields

Status: proposed

Problem and trigger: `packages/host/src/host/remote-cli.js` hardcodes `https://app.dreamide.dev` and requires an interactive browser device-code flow (`dream-host login`), which is awkward on headless servers and tied to user accounts.

Scope:

- Owning modules: `packages/host/src/host/remote-cli.js`, `packages/host/src/host/daemon.js`, `packages/host/src/host/relay-client.js`, `packages/protocol/src/types/remote-access.ts`, `packages/protocol/src/schemas/remote-access.js`.
- Remove `DEFAULT_RELAY_URL = "https://app.dreamide.dev"` and remove the `login` device-code command.
- Make `dream-host remote on` handle direct, scriptable relay registration and connection:
  - `dream-host remote on --relay <url> [--key <apiKey>] [--name <name>]`
  - Reads `DREAM_RELAY_URL` and `DREAM_RELAY_KEY` from environment variables as fallbacks so API keys don't have to appear in command-line arguments/shell history.
  - If `--relay` (or `DREAM_RELAY_URL`) + `--key` (or `DREAM_RELAY_KEY`) are provided (or the host is not yet registered), calls `POST <relayUrl>/relay/machines/register` with `Authorization: Bearer <apiKey>` to obtain a per-machine `machineToken`, then enables the host's outbound relay connection.
  - If the host already has a saved `relayUrl` + `machineToken`, `dream-host remote on` reconnects using the saved config without needing `--key` again.
- Keep `dream-host remote status`, `dream-host remote off`, and `dream-host remote check`.
- Remove `userEmail` from `relay-client.js`, `remote-cli.js` output, and `remote-access.ts` / `remote-access.js` (note: check `pnpm protocol:lock` after protocol changes).

Completion criteria:

- Running `DREAM_RELAY_URL=http://127.0.0.1:4100 DREAM_RELAY_KEY=... dream-host remote on --name box-1` registers and connects a headless daemon non-interactively with exit code `0`.
- Missing relay URL or key produces a clear actionable usage error and non-zero exit code (never falls back to `app.dreamide.dev`).
- `dream-host remote off` disconnects; a subsequent `dream-host remote on` reconnects cleanly using the saved `machineToken`.
- Protocol lock and host CLI tests pass.

Validation: `pnpm test`, `pnpm protocol:lock`, `pnpm typecheck`, `pnpm lint`.

Remaining/deferred: none.

Recovery: `docs/architecture/tasks/personal-relay.md`, `PRLY-05`, status `proposed`.

---

## PRLY-06: Self-hosting documentation, bespoke client guide, and architecture docs cleanup

Status: proposed

Problem and trigger: `GLOSSARY.md`, `docs/host-service.md`, and `docs/architecture/backlog.md` still describe the old Tailscale/Cloudflare/pairing UI or stale SaaS OAuth assumptions, and there is no guide for self-hosting `@dream/relay` or connecting bespoke clients.

Scope:

- Owning modules/docs: `docs/relay.md` (new), `docs/host-service.md`, `GLOSSARY.md`, `docs/architecture/backlog.md`.
- Write `docs/relay.md` covering:
  - Architecture overview (optional personal relay, E2EE zero-knowledge transport, per-machine tokens).
  - Self-hosting setup (local test, Node + systemd, reverse proxy WebSocket + `X-Forwarded-Proto` config, `DREAM_RELAY_KEY` and key rotation).
  - Connecting Dream Desktop, Dream Web, headless `dream-host`, and **bespoke clients** (`GET /relay/machines`, `WS /relay/ws/events`, `WS /relay/ws/client/:machineId` with `@dream/protocol/relay-mux.js` + `Authorization: Bearer <DREAM_RELAY_KEY>`).
- Update `GLOSSARY.md` (Connections settings page, Remote access, Browser client) and `docs/host-service.md` to reflect the personal relay model accurately.
- Update `docs/architecture/backlog.md` to remove the obsolete SaaS OAuth entry.

Completion criteria:

- A user following `docs/relay.md` from scratch can start `@dream/relay`, connect a desktop and a headless `dream-host`, open the web UI with their API key, and connect a bespoke client without touching Tailscale, `cloudflared`, or any external Dream service.
- `GLOSSARY.md` and `docs/host-service.md` match the implemented behavior and module ownership.

Validation: Manual walkthrough of `docs/relay.md` steps against a local relay + desktop + headless host.

Remaining/deferred: A local CLI bridge (`dream-host proxy`) for non-JS bespoke clients (e.g. `curl`/Python) that want plain HTTP/MCP access through an E2EE relay tunnel without implementing `relay-mux.js`.

Recovery: `docs/architecture/tasks/personal-relay.md`, `PRLY-06`, status `proposed`.
