# One Host per Dream client

Decision agreed 2026-12-27. Implement SH-01 through SH-07 as specified, with one reviewed commit each.

**One desktop uses one Host until restart. Many desktops and other apps can
share that Host.** Choosing a Host is an advanced setting. Opening a Project,
switching tabs and sending a prompt never involve choosing a machine.

## What people will see

Dream opens locally by default. There is no setup screen. The only Host
choice lives in Settings under Advanced.

```text
Host
  ● Local       Use this computer
  ○ External    Connect to a Dream Host
                [ https://dream.example.com ]

                [ Save and restart ]
```

External uses the same installed desktop UI. On the first connection, enter
a one-time device code from the selected Host. Subsequent launches reuse the
verified device session. There is no Host list, machine switcher or browser
sign-in. Returning to Local also requires a restart.

**The continuity check.** Start a chat on a Mac Studio using its local Host.
Connect a MacBook desktop to that same Host over HTTPS. Open the Project,
read the earlier messages, follow the running turn and reply in that chat.
Both desktops see the resulting history. Close either desktop and the
detached Host keeps running. Each desktop remembers its own tabs and splits.

The Host owns the working files, Git checkouts, Projects, chats, transcripts,
runs, terminals, provider sessions, model defaults, skills and MCP configuration.
Its installed CLIs and credentials execute the work. Each desktop owns its
workspace presentation. Connecting to the same repository on two independent
Hosts cannot provide this continuity. There is no database or CLI synchronization.
External requires the selected Host to be awake and reachable.

Other apps use the existing Hub API or MCP with their own App tokens. An
animation studio can have its own UI, Project kind and App data. It shares
agent handling with Dream and stays out of the IDE's catalog view.

## Decision and boundaries

This revises the earlier local-desktop and browser-client proposal. Keep
direct HTTPS access for the native desktop and Hub clients. Retire the
standalone browser IDE and its asset server. Keep the desktop's built-in
browser preview and local browser tools.

An SSH tab would retain provisioning, per-Project routing and forwarding.
A single endpoint lets the entire workspace run against one catalog. The
operator installs and updates the Host, configures its own reverse proxy
and enables direct access explicitly. The desktop manages no infrastructure
on that machine.

Excluded are mixed local and remote Projects, SSH provisioning, port
tunnels, discovery, Dream Relay, automatic failover, mobile UI, T3 Code
integration, history import between Hosts and domain-specific IDE views.

## Delivery order

Implement SH-01 through SH-07 in order. Keep each change buildable and ship
the cutover together. Do not release a desktop that hides sharing controls
while its bundled Host can still publish to a saved relay. Keep the existing
task IDs. Record commands, results, remaining criteria and deviations under
each ID. The migration, storage layout and setup details below are proposed
implementation choices.

This plan supersedes machine management in [HM-01 and HM-02](host-manager.md).
Preserve the [Hub contracts](host-hub.md) from HUB-01 through HUB-08.
Revisit HUB-10 after this work so the SDK only needs one endpoint. The SDK,
a studio app and the HUB-09/11/12 view work are separate projects.

## SH-01: Establish the behavior that must survive

Status: implemented

Problem and trigger. Retiring multi-machine support could break native
HTTPS, shared chats or independent apps even while a local IDE still works.

Scope. Start with `electron/desktop-host.test.js`, `electron/desktop-edge.test.js`,
the native HTTPS and device credential paths in `electron/connections/`, Host
API and auth tests, and the store's `catalog-two-clients.host.test.ts`.
Use disposable databases and a fake provider. Capture a pre-change mixed
workspace for SH-02. Exercise the existing native route before replacing
its supervisor. The final desktop setting is verified in SH-03 and SH-07.

Completion criteria

- A local desktop reattaches to a detached Host, discovers a surviving
  terminal and follows an active run. The local in-process fallback works.
- A second client using native HTTPS sees the same Project, transcript and
  active turn. Updates propagate both ways without changing the other
  client's selection. Revocation closes only that device's observers.
- A scoped App token creates a `studio.animation` Project, stores App data,
  starts a run and resumes events. The IDE omits that kind, the token cannot
  list unrelated IDE Projects, and MCP honors the same Grant.

Validation. `pnpm test desktop-host.test desktop-edge.test https-route.test app-token-api.test hub-mcp.test catalog-two-clients.host.test host-auth.test workspace-state.test` passed (67 tests). The same-token MCP check also passed on both listeners. The disposable TLS proxy uses OpenSSL and a fake provider. Terminal discovery uses a real detached daemon. Opus and Gemini identified malformed legacy rows and missing observer isolation. Both are now tested. Active-run resumption uses a new local observer on the fake-provider Host, separately from daemon reattachment. Combined detached-run and native window selection and the two-machine rehearsal remain SH-07.

## SH-02: Preserve existing workspaces and isolate each Host's layout

Status: implemented

Problem and trigger. Two Hosts can have identical Project IDs or paths. A
remote snapshot restored as local could direct a write to the wrong checkout.

Scope. Separate the installation's startup preference from the workspace it
selects. Coordinate `electron/workspace-database.js`, `electron/workspace-state.js`,
`packages/desktop-shared/src/{workspace-rows,persisted-*}.js` and the store's
`workspace-save.ts`. Apply ownership checks before normalization, deduplication,
catalog merge, workspace import or autosave.

1. Keep the Local workspace at its current path. Store the launch choice
   outside the workspace, scoped to the desktop profile. It holds Local or
   one External origin and its verified identity and credential reference.
   Keep secrets in the existing OS-backed credential store.
2. Open an isolated desktop workspace database for the verified external
   Host identity and fingerprint. A URL, path or Project ID alone cannot
   establish ownership. Switching back restores the earlier layout.
   Only the selected workspace has an active writer. Dormant data never
   becomes a connection list. Keep installation identity independent of it.
3. Back up the original mixed workspace consistently before rewriting it.
   Use the database lock and an interruptible, repeatable conversion with
   atomic replacement. On failure preserve the original and block autosave.
4. Default upgrades to Local. Preserve recognized local rows, closed Projects,
   saved prompts, settings, splits and order. Restore a valid local selection
   or the empty state. Retain old remote metadata in the backup. Never guess
   an External endpoint from an SSH alias, relay registration or active tab.
   Explain where the backup is and how to reconnect to the original Host.
5. On first External use, load its authoritative catalog. Recover old layout
   rows only with an unambiguous verified identity match. Otherwise start with
   a fresh layout. Leave the original Host databases, files and retired
   browser data untouched. Keep legacy row keys at the storage boundary.

Completion criteria

- Upgrade local-only, mixed, remote-active, remote-only and legacy fixtures.
  Include identical paths, colliding IDs, an interrupted conversion and an
  unavailable Host. Save, reload and repeat without loss or duplication.
- Local → External A → External B → Local restores the correct layout after
  each restart. No snapshot, draft, pending write or credential crosses
  identities. A changed Host at the same address cannot inherit the prior
  workspace. No missing catalog is treated as empty.
- A workspace backup restores client metadata. Chat history stays in the
  original Host database. Exports and logs contain no device secrets.

Validation. `pnpm test workspace-database.test workspace-state.test desktop-launch.test persisted-state-codec ide-store-persistence workspace-save` passed (92 tests). Disposable copies exercised rollback before rename, backup restore, duplicate identities, changed fingerprints and layout reuse. External startup selects these stores in SH-03. The legacy SQL host key remains private to the workspace format after SH-04.

## SH-03: Choose Local or External once at desktop startup

Status: implemented

Problem and trigger. The machine switcher currently changes which tabs,
Chats, settings and folders are available during a session.

Scope. Add the Advanced setting and resolve it in `electron/main.js` and
`electron/desktop-launch.js` before local catalog initialization. Keep the
Local versus External decision separate from `desktop-host-mode.js`, which
selects detached or in-process execution for Local only.

- Save an explicit change for the next launch. Validate the HTTPS origin.
  Honor unsaved draft prompts and flush the current workspace before
  restarting. Cancellation keeps the current choice and work intact.
- Local attaches to or starts the bundled Host as today. External skips
  local Host startup, catalog import, in-process fallback and local service
  control. Never stop a background Host that other clients may still use.
- For External, reuse `electron/connections/https-route.js`,
  `device-credentials.js` and the Host's `verified-https.js`. After Electron
  is ready, verify the origin and pinned identity. Reuse a matching grant
  or request a one-time code from `dream-host pair` in a small native desktop
  setup flow. Use the native session and renewal path. Keep the grant in
  the main process. No web session cookie or generic Host picker.
- Bind the desktop's existing API edge to one endpoint. Reuse
  `registerEndpointProxyRoutes` for HTTP, streaming and ticketed sockets.
  The renderer loads bundled assets and cannot select a target by request.
  Use the remote descriptor for External and respect local-only routes.
- Remove `header/machine-switcher.tsx`, Connections settings, SSH prompts,
  machine badges, per-feature Host choices and cross-Host copy actions.
  Keep recovery available even when no catalog can load.

Completion criteria

- Fresh Local launches need no configuration. External pairs once, restarts
  without another code and never starts or attaches to the local Host.
  A cancelled restart leaves unsaved work and the current endpoint intact.
- A bad code allows retry. An unavailable Host offers retry or a settings
  change and restart. An expired or revoked grant requires authentication.
  A changed identity, unsupported protocol or locked credential store blocks
  access with a specific explanation. Never silently fall back to Local.
- No desktop can issue work to two Hosts during a switch. The old session
  closes before the new one starts. Losing the client leaves Host runs intact.

Validation. `pnpm typecheck` and 121 tests in 14 suites passed, including desktop launch, lifecycle, preload, edge, HTTPS, Host settings, workspace and locales. The disposable HTTPS proxy exercised HTTP and ticketed WebSocket delivery. Review fixes cover setup lifetime, cancellation, returning grants, scoped 403 responses, and the SH-02 follow-up on local-only notices, durable replacement and trimmed legacy IDs. `pnpm inspect:dev` found no running renderer. Native visual inspection remains open.

## SH-04: Remove routing from the workspace and feature code

Status: implemented

Problem and trigger. A single visible machine still leaves features
responsible for resolving a Host and reconciling per-machine state.

Scope. Simplify `src/types/ide.ts`, the store's `workspace-*`, `host-reach.ts`,
`host-actions.ts`, catalog queues, baselines and settings sync. Remove
`activeHostId`, `lastActiveProjectIdByHost`, route lists, machine actions and
runtime `ProjectConfig.hostId`. Keep Project IDs and normalized paths.
Isolate legacy fields in SH-02.

Retire the request-body resolver in `src/lib/host-routing.ts`. Reduce
`src/lib/connections/` to one desktop endpoint, supervisor and catalog.
Keep identity checks, connection generations, event cursors, cancellation,
revision checks and the distinction between connected and ready.

Completion criteria

- Tabs, Chats, splits, activity dots, search, files, Git, worktrees, terminals,
  approvals, attachments, provider settings, skills and MCP use the bound
  Host without destination arguments. Switching Projects rejects stale results.
- Local uses native folder and editor actions. External browses the Host's
  filesystem. Never interpret a Host path or its localhost preview URL on
  the client computer. Gate incompatible editor, preview and browser tool
  actions by capability. No SSH or implicit file transfer.
- Disconnect during a turn and deliver a stale catalog after reconnect.
  Resume observers once, preserve drafts and never replay submissions.
  Two desktops reconcile catalog changes without sharing tab selection.
- No feature imports a machine list, guesses a Host by path or passes a
  constant `local` through the former routing API.

Validation. `pnpm typecheck` and 943 tests across 126 suites passed. A focused 50-test rerun covers review fixes including a cancelled folder/search request alongside a live HTTPS stream, blocked local-only routes and loopback previews. Project IDs and normalized paths now select work. Host IDs remain for descriptor verification and the legacy SQL workspace row key. Web bootstrap and peer listeners were disconnected here because they depended on the removed supervisor API. SH-05 removes the remaining storage and IPC plumbing. The second review also covers the SH-03 cleanup on failed startup and refusal classification.

## SH-05: Retire desktop machine management and simplify Host Manager

Status: implemented

Problem and trigger. Provisioning, route selection and tunnels remain in
Electron after the renderer stops requesting them.

Scope. Remove `electron/ssh/`, SSH and relay adapters, forwarding, askpass
packaging, `ssh-host-check`, obsolete IPC and multi-route helpers. Retire
`/api/hosts/:hostId/*` dispatch and its socket path. Preserve the single
endpoint proxy, native HTTPS verification and encrypted credential storage.
Remove web-only bootstrap, relay unlock, browser workspace IndexedDB and
peer-tab code from the renderer. Keep the desktop build and UI fixtures.

Reduce `packages/host-manager` to local status, startup preference, logs
and lifecycle controls. Retain a desktop menu entry for managing Local.
Remove sharing, discovery and relay credentials. Preserve the local browser
tool channel in `host-socket/browser-relay.js` and `src/lib/host-browser-relay.ts`.

Completion criteria

- No desktop action provisions a machine, opens a tunnel or dispatches to
  an arbitrary Host. Old IPC and proxy requests fail without forwarding.
  External still supports verified HTTPS, streaming and socket reconnect.
- Manager controls respect external service ownership and cannot stop an
  External endpoint. Local preview, browser tools, terminal recovery and
  ordinary Git operations including Git's own SSH use survive.
- The packaged desktop has no browser IDE entry point, relay chooser or
  SSH resources. Development rendering and inspection still work.

Validation. Typecheck and Vite build passed. 1,055 desktop, IDE, shared,
Host Manager, browser tool and route tests passed. The isolated Electron
renderer checks passed in both themes. Rechecked 29 IPC, package boundary
and native TLS tests after adding Local access to Manager in Advanced and
moving the cross-package continuity test to tests/integration. Installer
generation and shell syntax passed. Packaged inspection follows in SH-07.
Protocol lock replacement is coupled to the remaining SH-06 removals.

## SH-06: Retire Dream Relay and the browser IDE from the Host

Status: implemented

Problem and trigger. A Host with saved relay settings could keep sharing
after the UI disappears. Standalone builds also require the entire web IDE.

Scope. Default `packages/host/src/host/remote-access/` to local-only.
Retain explicit `--remote-port` and `--remote-origin` configuration behind
the operator's proxy, equivalent environment options, origin checks, native
device sessions, App tokens, Grants and revocation.

- Remove relay registration, retry, control and service support. Extract
  shared CLI calls from `relay-control.js` first. Preserve `pair`,
  `pair --app`, `devices`, `revoke`, `token` and direct status reporting.
  Retired commands explain the change without enabling access.
- Remove `packages/relay`, relay-only Protocol exports and the
  `remote-relay` capability. Preserve the Host's Linux service. Remove
  browser IDE asset serving, `--client-dir` and its environment option.
  Update `packages/host/scripts/build-runtime.mjs` and the Host job in
  `.github/workflows/package-installers.yml` to build without `--client dist`.
  Keep desktop renderer builds and authorized third-party Hub consumers.
- Treat removed routes as a breaking Host protocol change. Update
  `host-protocol.js`, supported versions and the Protocol lock together.
  Keep public `/api/v1` Operations, MCP bindings and Host storage compatible.

Completion criteria

- Fresh and formerly relay-enabled Hosts make no relay connections. No
  remote listener starts by default. Direct access requires explicit setup.
- External desktop pairing, renewal, revocation, streams, tickets, API scopes
  and SH-01 pass on the standalone runtime without web assets. A previous
  incompatible peer gets a useful error. No automatic remote upgrade occurs.
- Upgrades leave separately managed processes, registrations and remote
  data alone. Explain any necessary operator shutdown or upgrade.

Validation. Reviewed the protocol 4 to 5 lock diff. Removed relay, machine
proxy routes, enable and disable, and obsolete status fields. Hub Operations
and MCP contracts are unchanged. Frozen lockfile install passed. The full
check passed (2,150 tests), then 40 upgrade, lifecycle and CLI tests and
36 protocol and service checks passed after review fixes. Typecheck passed.
The macOS arm64 archive, SHA256SUMS, shell install and linked launcher
passed. Ran the native TLS tests on the installed standalone runtime with
DREAM_TEST_HOST_RUNTIME, including restart with preserved identity and data,
device renewal, tickets, streams, revocation and scoped app isolation.
Simulated active turns still use the source Host’s fake provider. Remaining
matrix and physical devices are release checks in SH-07.

## SH-07: Verify and release the cutover

Status: proposed

Problem and trigger. An upgrade can encounter a remote tab, a detached
daemon or a separately installed service. Connecting to a fresh database by
mistake would make existing history appear lost.

Scope. Update README, GLOSSARY, desktop and Host guides, development tools,
Cloudflare Tunnel setup, relay retirement notes, backlog and superseded tasks.
Review exports, lockfile, installers, workflows, fixtures and locales.

Completion criteria

- Document how to share an existing desktop's history. Use the same data
  directory and Host identity, finish active work before changing ownership,
  run one writer with direct access enabled, and have the Local desktop
  attach to it. Generate the device code against that exact running Host.
  Explain how to retire old services and credentials and restore a matching
  backup with writers stopped. Rehearse with disposable data.
- Verify the Mac Studio and MacBook scenario above with two native desktops.
  Search old history, continue a live turn, disconnect, reconnect and reply.
  Verify the same chat and checkout on both, independent layouts, one agent
  execution per prompt and no local fallback when the shared Host is offline.
- Verify clean install, mixed upgrade, manually managed Host, older daemon,
  Local → External → Local and the SH-01 independent app. Audit remaining
  SSH, relay, browser-client and machine-routing references.
- Standalone archives retain installers, database migrations and checksums.
  The native desktop and Host runtime build independently.

Validation pending. Run `pnpm check`, `pnpm vite:build` and `pnpm package:dir`.
Verify the runtime and installer matrix using the release workflow. Record
actual platform coverage and outstanding checks before release.

## Recovery

Task: docs/architecture/tasks/single-host.md#SH-07

Status: SH-01 through SH-06 implemented. Next SH-07.
Keep the cutover together. No release until the full validation pass.
