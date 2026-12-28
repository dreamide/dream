# Software design philosophy roadmap (5/10 → 10/10)

Follow-up architecture tasks from the full-codebase audit against John
Ousterhout's *A Philosophy of Software Design*. Quick wins (protocol enum
deduplication, derived `BROWSER_READ_ONLY_TOOL_IDS`, dead Electron no-op
removal, `@dream/relay` boundary tests, and stale comment cleanup) shipped
first. Completing `SDP-01` through `SDP-10` closes the four remaining failed
Quick Diagnostic rows: one-sentence module clarity, interfaces simpler than
implementations, change without caller impact (information hiding), and
newcomer boundary comprehensibility.

## Current review follow-up

The current review identified eight tasks on the single-Host desktop. These
are the scope of this pass. The earlier roadmap below is historical context
and includes superseded multi-host and relay proposals.

- DR-01 (done, 21 scheduler and Hub tests passed) Stop only the requested run, including during a pending claim. Preserve chat-level Stop.
- DR-02 (done, 51 tests passed including migration and retry) Persist each run’s current attempt and reply association across retries and transcript pagination.
- DR-03 (done, 52 Hub and agent tests passed) Return only the requested run’s pending approvals while retaining chat-level queries.
- DR-04 (done, 31 workspace and persistence tests passed) Use one definition of partial workspace writes on disk and in the renderer baseline.
- DR-05 (done, typecheck and 57 boundary and persistence tests passed) Own persisted types in desktop-shared and enforce runtime and type import direction.
- DR-06 (done, 65 Hub and scheduler tests plus 16 registry and API checks passed) Move run lifecycle and worktree operations behind focused Host interfaces.
- DR-07 (done, typecheck and 61 renderer and boundary tests passed) Separate transport, submission and Git warming from chat session ownership.
- DR-08 (done, 103 provider and scheduler tests passed) Encapsulate delegation model validation and OpenCode CLI generation policies.

Validation uses focused regression suites per task and a final `pnpm check`.
Recovery here uses the first pending DR entry and its affected module in GLOSSARY.md.

## Progress since the original audit

The refactoring work included the browser tools alongside the panel and
lifecycle changes. It completed parts of this roadmap. The problem
descriptions below describe the original audit. Remaining criteria still
apply to each candidate.

- SDP-02 and SDP-03 now have separate browser specs and driver, a shared
  Git record decoder, provider-specific usage modules, CLI update strategies
  and separate Codex goal, child, output, notification and file handlers.
  The Codex adapter imports Git core for file changes. The static imports
  from Git core do not lead back to the provider registry.
- SDP-04 and SDP-08 have split the codec and workspace operations behind
  their original public imports. See GLOSSARY.md for current ownership.
- SDP-06 now has separate quit and close handling, shortcuts and hello view.
- SDP-07 binds recovery in the renderer entry point. The package boundary
  suite guards against the store importing the chat runtime transitively.
- SDP-09 now separates the file tree, image preview and close dialog from
  the explorer, and PR files, discussion and reads from the panel view.

The full check and renderer production build passed. Manual verification remains in the architecture backlog.

## SDP-01: Seal package boundaries and eliminate cross-package type and relay protocol leakage

Status: proposed

Problem and trigger: `scripts/package-boundaries.test.js` checks only runtime
imports for `@dream/desktop-shared`, allowing four files
(`persisted-state-codec.js`, `host-connections.js`, `routes-to-dial.js`,
`theme-preferences.js`) to import 17 renderer-private types from
`../../../src/types/ide` plus undeclared `"ai"`. Meanwhile
`packages/protocol/package.json` uses wildcard `"./*": "./src/*"`, exposing
internal primitives (`relay-crypto.js`), and relay envelope frame tags and
close codes are duplicated independently in `packages/relay/src/hub.js` and
`packages/host/src/host/relay-client.js` even though `@dream/relay` declares
`@dream/protocol` as a runtime dependency.

Scope:

- Owning modules: `packages/protocol`, `packages/desktop-shared`,
  `packages/relay`, `packages/host/src/host/relay-client.js`,
  `src/types/ide.ts`, `scripts/package-boundaries.test.js`.
- Move shared workspace, host-connection, dial-route, and theme types out of
  `src/types/ide.ts` into `@dream/desktop-shared` (or `@dream/protocol` where
  shared with the Host) and re-export them from `src/types/ide.ts` if needed.
- Check both `runtime` and `types` imports for `@dream/desktop-shared` in
  `scripts/package-boundaries.test.js`.
- Replace wildcard `"./*": "./src/*"` in `packages/protocol/package.json` with
  an explicit `exports` map so internal helpers (`relay-crypto.js` low-level
  primitives, `host-proof.js`) stay encapsulated behind public entries.
- Share relay hub envelope constants and WebSocket close codes in
  `@dream/protocol` and consume them from both `packages/relay/src/hub.js` and
  `packages/host/src/host/relay-client.js` (or remove `@dream/protocol` from
  `@dream/relay`'s runtime `dependencies` if intentionally kept separate).
- Excluded: breaking changes to `protocol-lock.json` wire shapes.

Completion criteria:

- `scripts/package-boundaries.test.js` enforces both runtime and type
  boundaries across `@dream/protocol`, `@dream/desktop-shared`, `@dream/host`,
  `@dream/relay`, and `src/`.
- Zero files under `packages/desktop-shared/` import from `src/types/ide` or
  undeclared packages.
- `packages/protocol/package.json` exposes only explicit public entry points.
- Relay envelope frame tags and close codes have a single owner.
- `pnpm check` passes with `protocol-lock.test.js` green.

Validation: `pnpm check`.

Remaining/deferred: none.

Recovery: `docs/architecture/tasks/software-design-philosophy.md`, `SDP-01`,
proposed.

---

## SDP-02: Remove Host layer inversions and consolidate Host shared utilities

Status: proposed

Problem and trigger: Core domain modules in `packages/host/src/host/` reach
upward into HTTP route files (`hub.js` → `project-git-routes.js`,
`managed-folders.js` → `host-directory-routes.js`, `host/index.js` →
`chat-routes.js`). Five competing path-containment/equality helpers exist
across `packages/host` with divergent `realpath` and OS case-folding rules.
`packages/host/src/api/chat/browser-tools.js` (1,324 lines) fuses declarative
MCP tool specs, Electron `webContents` input automation, daemon WebSocket
relay adaptation, and Claude-specific `ai-sdk-provider-claude-code` wrapping.
`packages/host/src/api/project-git/core.js` leaks a `"HEAD "` string sentinel
across `core.js` and `worktree-lifecycle.js`.

Scope:

- Owning modules: `packages/host/src/host/`, `packages/host/src/api/chat/`,
  `packages/host/src/api/project-git/`, `scripts/package-boundaries.test.js`.
- Extract `readProjectTextFile`, `resolveHostDirectory`, and
  `executeChatRequest` out of `*-routes.js` into domain modules and add a
  boundary assertion ensuring `packages/host/src/host/**` never imports
  `*-routes.js`.
- Consolidate path-containment and path-equality checks (`files.js`,
  `managed-folders.js`, `worktree-lifecycle.js`, `branches.js`,
  `browser-tools.js`, `checkpoints/service.js`) into one shared,
  `realpath`-aware, platform-consistent helper.
- Split `browser-tools.js` into declarative tool specs/schemas, Electron
  `webContents` driver, and MCP transport/Claude adapter wiring so
  `createRelayedBrowserToolDefinitions` does not instantiate dummy bridged
  definitions just to strip handlers.
- Replace the `"HEAD "` detached-HEAD string convention in `project-git` with
  structured branch metadata internally, preserving the external API response
  shape.

Completion criteria:

- Zero imports from `packages/host/src/api/*-routes.js` inside
  `packages/host/src/host/**`, enforced by automated test.
- One canonical path-boundary helper used across all six former sites, with
  unit tests covering symlinks, `..` traversal, and Windows/macOS case
  sensitivity.
- `browser-tools.js` specs have zero dependency on `ai-sdk-provider-claude-code`.
- `pnpm check` passes.

Validation: `pnpm check`, including new unit tests for path boundaries and
host-layer import direction.

Remaining/deferred: none.

Recovery: `docs/architecture/tasks/software-design-philosophy.md`, `SDP-02`,
proposed.

---

## SDP-03: Decompose Host monoliths by knowledge

Status: proposed

Problem and trigger: Four load-bearing files in `packages/host` span 1,210–1,466
lines each and bundle unrelated responsibilities: `project-git/core.js` (6 git
domains, duplicating diff/numstat parsers with `checkpoints/service.js` and
splitting branch delete-block logic with `branches.js`),
`providers/usage-limits.js` (all 5 providers interleaved, with OpenCode
bypassing `readUsageLimits`), `chat/codex-app-server.js` (887-line `execute`
closure reaching into `project-git/core.js` and creating the circular import
noted in `providers/registry.js`), and `host/hub.js` (mixing catalog CRUD with
writable-path resolution, long-poll waiting, and 6-flag `finishWorktree`).
Adding a provider currently touches 13 files in `packages/host` alone.

Scope:

- Owning modules: `packages/host/src/api/project-git/`,
  `packages/host/src/api/checkpoints/service.js`,
  `packages/host/src/api/providers/`, `packages/host/src/api/chat/`,
  `packages/host/src/host/hub.js`, `packages/host/src/api/hub/operations.js`.
- Split `project-git/core.js` by knowledge: git/gh command execution, shared
  porcelain/name-status/numstat parsing (reused by `checkpoints/service.js`),
  and branch operations (unified with `branches.js` so `readBranchDeleteBlock`
  and `BLOCKED_DELETE_MESSAGES` live together).
- Move per-provider usage-limit fetchers out of `usage-limits.js` into
  provider-owned modules registered via `providers/registry.js`; route OpenCode
  through `readUsageLimits`; push `antigravity` model validation
  (`api/hub/operations.js:198`) and `cli-updates.js` provider switches onto
  registry records.
- Extract `codex-app-server.js`'s subagent tracker, diff enricher, and
  goal-mode state machine into cohesive helpers; inject the diff callback so
  the `codex-app-server` → `project-git` → `registry` cycle is broken.
- Extract `opencode-stream.js` prompt-echo detection onto a shared marker from
  `turn-prompt.js` and reuse `agent-turn.js` / `@dream/protocol/tool-call.js`
  for todo tool classification.
- Trim `hub.js` by moving filesystem/worktree/long-poll helpers out of the hub
  factory and tightening `finishWorktree`'s option surface; eliminate stacked
  one-line pass-throughs across `state-bus.js` / `catalog.js` /
  `run-queue-store.js` where they add no hiding.

Completion criteria:

- `project-git/core.js`, `usage-limits.js`, `codex-app-server.js`, and
  `hub.js` are decomposed into focused modules describable in one sentence.
- Zero `if (provider === "antigravity")` or similar provider switches outside
  `providers/registry.js` and provider-specific modules.
- No circular import between `codex-app-server.js`, `project-git`, and
  `providers/registry.js`.
- `pnpm check` passes.

Validation: `pnpm check` plus targeted provider/git/hub test suites.

Remaining/deferred: live CLI verification against Codex, OpenCode, and
Antigravity remains in `docs/architecture/backlog.md`.

Recovery: `docs/architecture/tasks/software-design-philosophy.md`, `SDP-03`,
proposed.

---

## SDP-04: Deepen Protocol and Codec interfaces

Status: proposed

Problem and trigger: `packages/desktop-shared/src/persisted-state-codec.js`
(1,647 lines, 27 exports) combines defaults, legacy migrations, encode/decode,
SQL row mapping, and live invariants; `src/types/ide.ts` manually duplicates
`ProjectEntry`/`ChatEntry` from `catalog-entries.js`; `src/lib/ide-defaults.ts`
is a 23-symbol pass-through re-export barrel duplicating `getProjectName`;
`packages/protocol/src/tool-call.js` (1,045 lines, 25 exports) forces callers
to switch on `ToolKind` across 13 separate `describe*` functions; and
`packages/protocol/src/schemas/` scatters 7–17 line single-schema files while
hiding project-file schemas inside `schemas/project-git.js`, prompt formatting
inside `schemas/chat.js`, and 16 PR actions on a flat 14-field bag in
`schemas/code-pull-request.js`.

Scope:

- Owning modules: `packages/desktop-shared/src/persisted-state-codec.js`,
  `packages/protocol/src/tool-call.js`, `packages/protocol/src/schemas/`,
  `src/lib/ide-defaults.ts`, `src/types/ide.ts`.
- Split `persisted-state-codec.js` by knowledge (defaults/settings,
  codec/migrations, workspace SQL rows) and replace the positional `kept`
  parameter on `decodeCatalogEntries` with an options object.
- Derive `ProjectConfig`/`ChatConfig` in `src/types/ide.ts` from
  `ProjectEntry`/`ChatEntry` so adding a persisted field touches fewer layers;
  remove `src/lib/ide-defaults.ts` pass-throughs and deduplicate
  `getProjectName`.
- Expose a single discriminated `describeToolCall(part)` in `tool-call.js` and
  make internal helpers (`isRecord`, path readers) private.
- Relocate project-file schemas out of `schemas/project-git.js` and prompt
  formatting / step limits out of `schemas/chat.js`; consolidate tiny
  single-schema files into cohesive domain schema modules aligned with
  `HOST_ROUTES` and `types/`.
- Excluded: wire-breaking changes refused by `protocol-lock.mjs` (any schema
  narrowing such as discriminating `code-pull-request` must preserve wire
  compatibility or bump protocol version deliberately).

Completion criteria:

- `persisted-state-codec.js` is replaced by focused modules with clear,
  smaller interfaces.
- Callers consume `describeToolCall(part)` rather than switching across 13
  `describe*` exports.
- `src/lib/ide-defaults.ts` pass-through barrel is removed.
- `pnpm check` (including `protocol-lock.test.js`) passes.

Validation: `pnpm check`.

Remaining/deferred: migrating `schemas/code-pull-request.js` to a strict
discriminated union if it changes `protocol-lock.json` requires a coordinated
protocol capability/version decision.

Recovery: `docs/architecture/tasks/software-design-philosophy.md`, `SDP-04`,
proposed.

---

## SDP-05: Unify Electron route adapters, consolidate encrypted storage, and remove dead daemon modes

Status: proposed

Problem and trigger: `electron/connections/desktop-connections.js` hardcodes a
3-way `if (route.kind === ...)` chain because `ssh-route.js` takes
`(hostId, route, options)` while `https-route.js` and `relay-route.js` take
`(route, options)` and `desktop-connections.js` constructs `ssh-route.js`
internally. `ssh-route.js` and `ssh-hosts.js` double-multiplex keys (`ssh-hosts`
retains dead same-`hostId` replacement logic that can never trigger).
`device-credentials.js` and `relay-config.js` duplicate `safeStorage` atomic
file persistence with divergent Linux readiness behavior. IPC token stripping
is duplicated in `desktop-handlers.js` and `main.js`. `desktop-host.js` retains
an unused `independent: false` session-owned daemon branch (hardcoded `true` in
`main.js`), and `main.js`/`desktop-tray.js` hand-roll the remote-access HTTP
check already owned by `@dream/host`'s `readLocalHostRemoteAccess`.

Scope:

- Owning modules: `electron/connections/`, `electron/ssh/ssh-hosts.js`,
  `electron/desktop-host.js`, `electron/desktop-tray.js`,
  `electron/desktop-handlers.js`, `electron/main.js`.
- Standardize `ssh-route.js`, `https-route.js`, and `relay-route.js` on a
  single `(route, options)` `RouteAdapter` signature registered in a
  `Map<RouteKind, RouteAdapter>` inside `desktop-connections.js`; merge
  `ssh-route.js` and `ssh-hosts.js` (or remove dead replacement machinery).
- Centralize IPC endpoint/status sanitization (token stripping) inside
  `desktop-connections.js` so callers cannot accidentally leak tokens.
- Extract one `electron/connections/encrypted-json-store.js` shared by
  `device-credentials.js` and `relay-config.js` with uniform Linux
  `safeStorage` readiness handling.
- Remove the dead `independent: false` daemon-ownership branch from
  `desktop-host.js` (updating legacy tests accordingly) and reuse
  `@dream/host`'s `readLocalHostRemoteAccess` in `main.js`/`desktop-tray.js`.

Completion criteria:

- `desktop-connections.js` dispatches route adapters through a uniform
  registry with zero `route.kind` `if/else` chains for `open()`.
- One encrypted JSON store module owns `safeStorage` checks and atomic writes.
- Token stripping occurs in one place before status/endpoint leaves
  `desktop-connections.js`.
- `pnpm check` passes.

Validation: `pnpm check` plus `electron/connections/*.test.js`,
`electron/desktop-host.test.js`, `electron/desktop-tray.test.js`.

Remaining/deferred: live macOS/Linux/Windows `safeStorage` verification remains
in `docs/architecture/backlog.md`.

Recovery: `docs/architecture/tasks/software-design-philosophy.md`, `SDP-05`,
proposed.

---

## SDP-06: Decompose `electron/main.js` and slim desktop launch and IPC orchestration

Status: proposed

Problem and trigger: `electron/main.js` (919 lines) mixes composition root with
~12 concerns—including an inlined async draft-check RPC protocol (`L332-L402`),
DevTools shortcut dispatch, proxy setup, hidden `helloView` telemetry, and
`before-quit` flushing—and relies on forward-referenced mutable globals
(`desktopConnections`, `trayMode`, `quitCleanupDone`, `installId`).
`desktop-launch.js` requires a 20+-function DI bag for thin temporal
sequencing; `desktop-handlers.js` carries a 19-key dependency bag with ~15
trivial pass-throughs; `workspace-state.js` leaks stringly-typed write-set keys
(`"config"`, `"workspace"`, `"workspace-changes"`); and
`browser-agent-bridge.js` mutates global `ipcMain` during construction.

Scope:

- Owning modules: `electron/main.js`, `electron/desktop-launch.js`,
  `electron/desktop-handlers.js`, `electron/workspace-state.js`,
  `electron/browser-agent-bridge.js`, `electron/ssh/prompt-broker.js`.
- Extract `confirmEditorDrafts` into a focused broker (or generalize
  `prompt-broker.js`), and extract window creation/shortcuts/telemetry
  (`helloView`) into cohesive Electron modules so `main.js` is a thin, linear
  composition root with no forward-referenced mutable closures.
- Collapse `desktop-launch.js`'s dependency bag into cohesive collaborators
  (persistence, host, renderer) and remove dead legacy stubs
  (`relayEnableThisMachine`/`relayDisableThisMachine` in `desktop-handlers.js`
  once verified unused by any renderer/protocol caller).
- Export typed write-set key constants from `workspace-state.js` and encapsulate
  the two-step `readOrCreatePersistedInstallId` / `loadPersistedThemePreference`
  enqueue protocol inside `workspace-state.js`.
- Inject `ipcMain` explicitly into `createBrowserAgentBridge` instead of
  importing the global singleton.

Completion criteria:

- `electron/main.js` reads linearly top-to-bottom with zero forward-referenced
  `let`/`const` closures and no inlined RPC protocols.
- Zero raw string write-set names outside `workspace-state.js`.
- `createBrowserAgentBridge` registers IPC listeners only through its injected
  `ipcMain` dependency.
- `pnpm check` passes.

Validation: `pnpm check` plus desktop startup/reload/quit smoke check in Electron.

Remaining/deferred: sharing tray choreography between `electron/desktop-tray.js`
and `packages/host-manager/src/main.js` can be evaluated if a third Electron
tray entry point appears.

Recovery: `docs/architecture/tasks/software-design-philosophy.md`, `SDP-06`,
proposed.

---

## SDP-07: Replace renderer global registration hooks and break the store/chat-runtime cycle

Status: proposed

Problem and trigger: Renderer startup relies on 7 module-load / late-bound
global registrations (`setChatSubmitter`, `setHostResolver`,
`setHomeConnectionForgetHandler`, `configureHomeHostSettings`,
`setChatRuntimeTranslators`, and 2 `webRelay` handlers) plus 10+ module-level
singletons. `ide-store.ts` → `store/connection-follow.ts` → `chat/chat-runtime.ts`
→ `ide-store.ts` forms a circular import that works only because `useIdeStore`
is read inside functions after evaluation. Forgetting a host requires manually
clearing 7 independent registries in `saved-host-connection-edits.ts:55-66`,
and `chat-runtime.ts` (1,227 lines) mixes session pooling, live-transcript
pub/sub, HTTP/SSE replay transport, turn submission, and hidden store-subscriber
side effects (commit-message warming).

Scope:

- Owning modules: `src/components/ide/ide-store.ts`,
  `src/components/ide/store/connection-follow.ts`,
  `src/components/ide/store/chat-submitter.ts`,
  `src/components/ide/store/saved-host-connection-edits.ts`,
  `src/components/ide/chat/chat-runtime.ts`,
  `src/components/ide/chat/chat-submission.ts`,
  `src/lib/connections/runtime.ts`, `src/lib/host-routing.ts`.
- Create an explicit composition root (e.g. `src/components/ide/app-runtime.ts`)
  that wires `followConnections` (passing `reattachChatStreams`), host routing,
  chat submission, and home host settings explicitly at startup—eliminating the
  import cycle and removing module-load side-effect registrations.
- Replace the 7-registry manual checklist in `forgetHostRuntime` with a single
  host-lifecycle registry where each per-host owner registers a disposer once.
- Split `chat-runtime.ts` by knowledge: HTTP/SSE replay transport, AI SDK
  session pool + live-transcript view, and commit-message warming (moved out of
  `chat-runtime.ts`, matching the existing `backlog.md` item); deduplicate
  model/provider availability checks between `chat-submission.ts` and
  `chat-runtime.ts`.

Completion criteria:

- Zero circular imports between `src/components/ide/store/**` and
  `src/components/ide/chat/**` (verified by a static import-cycle test or
  `madge`/AST check).
- `forgetHostRuntime` calls one host-disposer registry instead of 7 separate
  singletons.
- `chat-runtime.ts` owns only session lifecycle and live-transcript views.
- `pnpm check` passes.

Validation: `pnpm check` plus `connection-follow.test.ts`,
`chat-runtime.test.ts`, `chat-runtime-question.test.ts`, and
`chat-submission.test.ts`.

Remaining/deferred: none.

Recovery: `docs/architecture/tasks/software-design-philosophy.md`, `SDP-07`,
proposed.

---

## SDP-08: Break up `IdeState`, consolidate transcript/workspace ownership, and decompose `workspace-document.ts`

Status: proposed

Problem and trigger: `IdeState` (`store/ide-store-types.ts`) flattens 52 state
fields and 124 actions (176 members) across 17 slices, storing 25+ parallel
`Record<string, ...>` maps that require manual cleanup registration in
`store/project-runtime-state.ts`. Transcripts (`messagesByChatId`) are mirrored
and reconciled across 4 separate owners (`WorkspaceDocument`, `IdeState`,
`transcript-cache.ts`, `chat-runtime.ts`). `store/workspace-document.ts`
(1,920 lines, 39 exports) spans 4 domains, `src/types/ide.ts` (902 lines) is a
catch-all file, and `project.standalone` / `project.worktree` / `getDesktopApi()`
branches leak across 20–25 renderer files.

Scope:

- Owning modules: `src/components/ide/store/`, `src/components/ide/ide-store.ts`,
  `src/components/ide/project-kind.ts`, `src/lib/connections/platform.ts`,
  `src/types/ide.ts`.
- Group per-project and per-chat ephemeral runtime maps into encapsulated
  entity runtime records so closing/purging a project or chat drops all its
  runtime state in one deletion; remove the 9 dead `IdeState` members listed in
  `docs/architecture/backlog.md`.
- Designate a single authoritative client-side owner for loaded chat
  transcripts rather than syncing `messagesByChatId` across 4 structures.
- Split `workspace-document.ts` into focused submodules behind one facade (host
  focus/reassignment, ordinary vs. standalone project lifecycle, catalog
  reconciliation, multi-chat column layout) and split `src/types/ide.ts` into
  domain type modules (`desktop-api.ts`, `connections.ts`, `workspace.ts`,
  `browser.ts`).
- Expand `project-kind.ts` into a capability descriptor (`capabilitiesOf(project)`)
  and route desktop/web/relay checks through `ClientPlatform` capabilities so
  UI components stop branching directly on `project.standalone`,
  `project.worktree`, `webRelay`, and `getDesktopApi()`.

Completion criteria:

- `IdeState` no longer maintains 25+ separate flat entity-keyed maps or the 9
  dead members.
- `workspace-document.ts` is split into cohesive, single-sentence modules with
  existing invariant tests green.
- `messagesByChatId` has one authoritative store/cache owner with no redundant
  mirroring in `WorkspaceDocument`.
- Direct `webRelay` / `getDesktopApi()` imports outside `src/lib/connections/`
  and `src/lib/electron.ts` are eliminated or justified at desktop-only edges.
- `pnpm check` passes.

Validation: `pnpm check` plus `pnpm bench:workspace` to confirm no regression
in catalog-apply or save performance.

Remaining/deferred: moving projects/chats completely out of `WorkspaceDocument`
into a pure host-catalog store remains a larger staged evolution tracked in
`GLOSSARY.md` and `docs/architecture/backlog.md`.

Recovery: `docs/architecture/tasks/software-design-philosophy.md`, `SDP-08`,
proposed.

---

## SDP-09: Decompose monolithic UI panels, curb prop explosion, and merge micro-file clutter

Status: proposed

Problem and trigger: Six UI panels span 856–1,329 lines and mix imperative
engines, parsers, RPC calls, and presentation (`pull-requests/panel.tsx`,
`file-explorer-panel.tsx`, `browser-panel.tsx`, `streaming-message.tsx`,
`chat-composer.tsx`, `settings-workspace.tsx`, `chat-stack.tsx`).
`ChatComposerProps` exposes 34 props (with overlapping booleans `isActive`,
`isProcessing`, `isWorking`) and `WorkspaceSlidingPanelProps` exposes 22 props
including raw layout refs. Meanwhile `src/components/ide/` has 125 top-level
files including trivial micro-files (`chat-constants.ts` 1L, `tab-styles.ts`
9L, `transcript-window.ts` 15L, and 4 nearly identical provider-catalog
wrappers).

Scope:

- Owning modules: `src/components/ide/assistant-message/streaming-message.tsx`,
  `src/components/ide/pull-requests/panel.tsx`,
  `src/components/ide/file-explorer-panel.tsx`,
  `src/components/ide/browser-panel.tsx`,
  `src/components/ide/chat/chat-composer.tsx`,
  `src/components/ide/workspace/chat-stack.tsx`,
  `src/components/ide/workspace/sliding-panel.tsx`,
  `src/components/ide/settings-workspace.tsx`,
  `src/components/ide/chat/{provider-commands,use-provider-commands,provider-skills,use-provider-skills}.ts`.
- Extract pure/imperative engines out of giant components:
  - `streaming-message.tsx` → pure markdown/HAST offset parser & reveal pacer
    module + thin React view.
  - `browser-panel.tsx` → dedicated `<webview>` imperative controller module +
    UI chrome.
  - `file-explorer-panel.tsx` → language inference / CSS constants / recovery
    dialog extracted from the tree/editor host.
  - `pull-requests/panel.tsx`, `settings-workspace.tsx`, and `chat-stack.tsx` →
    split data/controller logic from sub-views.
- Group `ChatComposerProps` into cohesive value objects (`draft`, `model`,
  `status`, `slots`) and collapse overlapping booleans.
- Inline trivial 1–15 line micro-files (`chat-constants.ts`, `tab-styles.ts`,
  `transcript-window.ts`) into their single owning module and collapse the 4
  provider-catalog wrapper files into one generic hook.

Completion criteria:

- Extracted markdown/HAST pacing engine has dedicated unit tests.
- `ChatComposerProps` has ≤12 top-level props with no redundant status booleans.
- Each of the 6 former 850–1,329L panels is decomposed along clear view vs.
  controller/engine boundaries.
- `pnpm check` passes and fixture inspection confirms zero visual/behavioral
  regressions in light and dark themes.

Validation: `pnpm check` plus `src/dev/fixtures.tsx` inspection per
`docs/development-tools.md`.

Remaining/deferred: none.

Recovery: `docs/architecture/tasks/software-design-philosophy.md`, `SDP-09`,
proposed.

---

## SDP-10: Close interface-comment and design-rationale documentation gaps

Status: proposed

Problem and trigger: While core packages maintain strong Ousterhout-style
abstraction and invariant comments, several complex, high-risk modules have
almost zero documentation: `electron/updater.js` (monkey-patches private
`electron-updater` internals at lines 110–140 with no rationale),
`packages/host-manager/src/control.js` (action/payload contracts undocumented),
`packages/host/src/api/providers/usage-limits.js` (1/12 exports documented),
`packages/host/src/api/checkpoints/service.js` (3/16 exports documented),
`packages/host/src/api/project-git/{core,actions}.js` (no headers, key exports
undocumented), `packages/protocol/src/schemas/*` (boilerplate or zero comments),
and giant UI panels (`chat-stack.tsx` 0.2%, `pull-requests/panel.tsx` 0.3%,
`streaming-message.tsx` 1.3%, `browser-panel.tsx` 2.1%).

Scope:

- Owning modules: `electron/updater.js`, `packages/host-manager/src/control.js`,
  `packages/host/src/api/providers/`, `packages/host/src/api/checkpoints/service.js`,
  `packages/host/src/api/project-git/`, `packages/protocol/src/schemas/`,
  `packages/protocol/src/{model-selection,model-options,tool-call}.js`, and the
  complex UI panels refactored in `SDP-09`.
- Add concise interface comments describing abstractions, invariants, edge
  cases, and "why" rationale (following `CODING_STANDARDS.md`: never cite task
  IDs, never restate signatures).
- Specifically document why `electron/updater.js` overrides
  `stagingUserIdPromise`, `isUserWithinRollout`, and `computeFinalHeaders`, and
  document the HAST pacing invariants in `streaming-message.tsx`.
- Update `GLOSSARY.md` wherever `SDP-01`–`SDP-09` move module ownership.

Completion criteria:

- Every public entry point in the listed modules has an interface comment
  explaining its contract and non-obvious invariants.
- Every monkey-patch or subtle ordering constraint carries a "why" comment.
- `GLOSSARY.md` matches the post-refactor module owners.
- `pnpm check` passes.

Validation: `pnpm check` and targeted review against `CODING_STANDARDS.md`.

Remaining/deferred: none.

Recovery: `docs/architecture/tasks/software-design-philosophy.md`, `SDP-10`,
proposed.
