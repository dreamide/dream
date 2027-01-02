# Architecture backlog

Open work carried over from completed architecture task documents that were
deleted once their tasks were implemented. Each item was explicitly deferred,
excluded or left pending in its task and was still open when this list was
written. The originals are in git history:
`git log --diff-filter=D -- docs/architecture/tasks/`.

## Desktop Host release checks

- On installed builds with two independent External Hosts, verify the title
  bar selector, renaming, address changes and forgetting a pairing during
  recovery. Check that the last selection and both layouts survive relaunch.
  Check that a round trip reuses each view and that hiding a connection
  changes only the selector. Keep background monitoring and simultaneous
  workspaces outside the saved Hosts feature.

- Verify the in-app connection screen on installed builds with an unreachable
  External Host and an incompatible Local Host. Check theme, pairing, changed
  identity, draft cancellation and switching in the same window. Compare a
  running Host with an updated build, inspect the workload and logs, then
  confirm that a manual restart clears the warning. Repeat after editing
  Host source in development. (HM-03)
- Before release, run the [two-computer rehearsal](../desktop-connections.md)
  on a Mac Studio and MacBook with two installed desktops. Search old
  history, watch a live turn, sleep and reconnect, reply once, and check
  the same checkout and chat with independent layouts. Verify a single
  execution per prompt and no fallback when External is offline. Exercise
  cancellation with unsaved files, OS credential storage, changed identity,
  revoked credentials and Local → External A → External B → Local. (SH-01–07)
- Repeat the upgrade and rollback with installed desktops. Check the
  mixed-layout backup, older desktop daemon, manual service, clean profile,
  identity and secrets backup, and operator retirement of an old relay.
  The standalone rehearsal used the v0.44.0 source Host, the installed
  0.45.0 archive and a stopped backup restored under v0.44.0. The Project,
  Host ID and fingerprint survived both transitions. (SH-02–07)
- Run the installer workflow on Linux x64 and arm64, Windows x64 and macOS
  arm64 before publishing. Check PowerShell, systemd, signatures, checksums,
  published downloads, terminal recovery and in-app Host controls.
  Keep the Host and desktop release versions aligned. Version 0.44.0
  identifies the old protocol and must not be reused. (SH-05–07)

  On macOS arm64, `pnpm check`, `pnpm check:renderer` in both themes,
  `pnpm vite:build` and `pnpm package:dir` passed. The 0.45.0 desktop
  includes the manager and a protocol 5 Host. The separate Host archive
  passed SHA-256 verification, shell installation from local release files,
  the linked launcher, migration and PTY checks, and the HTTPS integration
  suite with `DREAM_TEST_HOST_RUNTIME`. The installed Host also reported
  an occupied port, skipped pairing and shut down cleanly. Active turns
  use a fake provider in the source suite. The full run with the installed
  runtime passed 2,152 tests in 277 files. The directory build skipped notarization.
- Future clients and domain-specific views belong to HUB-09 through HUB-12.
  The SDK should use one endpoint per client. History transfer between
  independent Hosts, mobile UI and T3 integration are outside this change.
  Mixed workspaces, provisioning, discovery and relay routing are retired.

## Workspace and host reliability

- Exercise unsaved drafts through desktop quit, tray, reload, window close
  and a concurrent external file change. Drafts live in memory. A download
  preserves a copy locally. Native destination selection, three-way merge
  and file watching remain follow-ups. Check recovery of a failed branch
  save before sending the first follow-up turn. (was REL-01, reliability.md)
- The turn registry retains all replay bytes until each turn ends. Measure
  longer turns before choosing a spill policy that preserves byte offsets
  and full reattachment. The browser panel mounts only the visible tab and
  agent-owned tabs. Measure their memory in Electron under load. Use
  `pnpm bench:workspace` for the synthetic baseline. (was REL-03,
  reliability.md)

## Connections & remote hosts

- Paired devices act as the host's OS user with no project isolation: a view
  session can read any file by path, including a daemon's `host.json`. Team
  tenancy and per-project grants were never built. (was CONN-02,
  remote-connections.md)
- A native mobile client and its push notifications are a separate, unscheduled
  project. It would reuse the host API, identity, device sessions and HTTPS
  routes, and needs its own specification before work starts. (was CONN-09 and
  CONN-10, remote-connections.md; DH-17, detached-host.md)
- A host-owned browser: a Chromium service on the execution host with
  persistent tabs, per-project storage, agent automation and streamed viewing
  and control, so an agent can browse with no desktop attached. Today the
  desktop window lends its browser to the Local Host. Audio and picture-in-picture
  would follow. (was CONN-11, remote-connections.md)
- Chats waiting on an approval are not dropped from
  `hostAwaitingApprovalChatIds` when their project closes. (was DH-06,
  detached-host.md)
- The Host's route handlers are not checked against the Protocol's response
  types (`packages/protocol/src/types/`): `electron/` is not type-checked, so a
  handler can answer a shape its type does not describe, and the Protocol lock
  would not notice. (what HUB-07 left of ARC17-14, host-hub.md)

## Hosts & desktop

- The `dream-host` npm launcher has never been published. The release workflow
  skips it without an `NPM_TOKEN` repository secret (none is set) and needs the
  `dream-host` package name. Installing against a published release archive was
  never exercised either. (was DH-04, detached-host.md; CONN-06,
  remote-connections.md)
- The OS-held state lock does not notice its lock file being deleted while it
  is held. (was DH-01, detached-host.md)

## Chats & turns

- The renderer still writes its own copy of the chat row's Provider session in
  `chat-runtime.ts` and clears it on a model or speed change. Removing the copy
  touches the codec, `src/types/ide.ts`, branching, stash and the delegation
  store. (was PSD-01, provider-session-decision.md; ARC17-01,
  review-20261117.md)
- Renderer finish saves of a transcript remain beside the host's turn saves.
  Removing them needs host-owned chat metadata and durable user answers.
  (was PERF-01, v0.26.0-performance.md; PDRY-01, transcript-cache-ownership.md)
- Codex subagent threads are not reported as sessions, so their browser tool
  calls fall back to the newest-turn guess instead of their own project.
  (was ARC17-06, review-20261117.md)
- Delegation has no automatic parent wake-up when a child finishes (parents
  poll `task_status`) and no isolated worktrees for child chats.
  (was ORCH-05, host-orchestration.md)
- Standalone chats: the `~/.dream/chats` root is not configurable.
  (was SC-01, standalone-chats.md)
- A purged chat's folder whose removal fails (a file held open on Windows, or
  the host stopping mid-removal) is left behind and not retried; the sweep
  keeps it because it is not empty, and nothing lists it. The renderer stops a
  purged Project's terminals without waiting before the host removes the
  folder. (was SC-05, standalone-chats.md; CV-02, chats-view.md)
- Converting a chat into a Project: a host crash between moving the folder and
  writing the catalog leaves the folder at the destination and the Project at
  the old path (no journal); a turn or shell started on the Host during the
  move is not blocked (the window refuses first); a save another window
  queued before the conversion can briefly restore the old path; the Host's
  refusals are shown in English. Any chat folder the host owns can be moved by
  a client that can operate the host. (was CV-05, chats-view.md)
- The draft clear inside `setMessagesForChat` was not moved into the workspace
  document, because it sits on the streaming hot path. (was WSDOC-01,
  workspace-document-removals.md)

## Providers

- Antigravity gets no Dream-managed MCP servers (`mcp: false`), so it cannot
  initiate delegation. (was AGY-01, antigravity-provider.md;
  ORCH-05, host-orchestration.md)
- A queued, failed or interrupted run saved for the removed Cursor provider is
  not moved to Grok; retrying it fails with "Unknown agent provider: cursor".
  (was RC-01, remove-cursor.md)
- Antigravity's `ask` permission mode runs `--mode plan`; interactive mid-turn
  approval was deferred. (was AGY-01, antigravity-provider.md)
- Antigravity gets attachments only as text descriptions, not files it can
  open; and nothing probes its `--conversation` before sending, so a resume is
  reported without being checked. (was ARC14-07 and ARC14-08, review-20261114.md)
- Reconstructed history is bounded to Codex's limits (about 175,000 tokens) for
  every text adapter; bounds sized to each Provider's context window were
  deferred. (was ARC14-07, review-20261114.md)
- One-shot agent CLI runs: no caller passes a `signal`, so chat titles and git
  text cannot be stopped; Grok's `timeoutMs` bounds only the prompt request
  (initialize, authenticate and session creation keep the 30-second ACP
  default); and the ACP connection and Codex app server keep their own spawn and
  lifetime (Codex's stderr tail is 20,000 characters, the shared one 64,000).
  (was ARC14-04, review-20261114.md)
- Claude credentials: a 429 refreshes the token (rotating the refresh token);
  a refresh whose write-back fails can leave a dead stored token; the keychain
  write passes the whole credential document as a `security` argument, visible
  to other processes; two concurrent 401s each refresh with the same token; and
  `withAccessToken` relies on a `status` that only `fetchClaudeUsageWithToken`
  sets. (was ARC17-13, review-20261117.md)
- Grok credentials: an expired credential is sent when it is the only one, and
  an expiry too large for a `Date` throws a `RangeError` instead of answering
  "Run `grok login`". (was ARC17-13, review-20261117.md)
- `codex-auth.js` is plain functions with no tests; it was not made a factory
  over injected sources like the other Provider auth modules. (was ARC17-13,
  review-20261117.md)

## Imagine

From AW-03, [agent-workspaces.md](tasks/agent-workspaces.md#aw-03-imagine).

- Create images with OpenCode, and let Claude Code hand an image request to
  another provider's agent.
- An image made in an ordinary chat stays where its agent keeps it. The
  transcript offers to open it but does not show it.
- Dragging an image into the chat, thumbnails in the sidebar, and video.
- Pointing at the part of an image to change, and one-click edits such as
  removing the background.
- The view lists the first 5,000 files of a collection's folder.

## Bots

From AW-02, [agent-workspaces.md](tasks/agent-workspaces.md#files-in-a-bots-chat).

- A Files page for each bot: a flat list of its folder, newest first, to add,
  open and remove files.
- Browsing shown in the chat, so a bot's agent can have Dream's browser tools
  again. Until then its turns get none.
- Previews of PDF, Office and HTML files. They open in another app.
- When two of a bot's chats run at once, a reply that ran a command can show a
  card for a file the other chat made: a checkpoint covers the whole folder.
- Chats still has the workspace's panels. It could use the cards and viewer.
- Schedules, from AW-04: read the time from the typed prompt and fill in the
  form with it; a chat with nothing to report that stays quiet; starting Dream
  at login so times are not missed; schedules outside Bots.
- Results, from AW-05: a headline the run writes, in place of the schedule's
  name; what is new since the last run, above a result; “do this every time”
  from a reply. The Host would ask each run for the first two. The ready-made
  jobs tell a bot to keep its results in its folder and read the last one.

## Git

- A branch's base is not fully consolidated: the status's `baseBranch` and the
  branch list's base block still come from `defaultBranch`, not `baseOf`;
  current-branch reads and `getGitDiffBaseRef` were left where they are; and
  GitHub's own default branch is never asked, so a repository whose base only
  GitHub knows offers no pull request. (was ARC17-03, review-20261117.md)
- The pull request description sanitizer strips only a lone opening fence, so a
  description the model wraps in a ```` ```markdown ```` fence keeps it.
  (was ARC17-10, review-20261117.md)
- Committing with no message from the host ("commit, push and create" with
  generation off) generates on `openai` with no model. (was ARC17-10,
  review-20261117.md)
- The pull request panel reads comments and files in GitHub's raw shape
  (`html_url`, `user.login`), and `createProjectPullRequest` runs `gh pr create`
  from `actions.js` rather than through the pull requests module.
  (was GHPR-01, github-pull-requests.md)
- The worktree dialog's per-file compare diffs (`CompareFileRow`) load inside
  the dialog rather than as Project resources. (was FWT-01, worktree-finish.md)

## Files & workspace

- Files panel drafts are not kept across a restart or a project close.
  (was FES-01, file-editor-session.md)
- The file tree takes the files refresh key as `refreshVersion` instead of
  reading through Project resources. (was PFT-01, project-file-tree.md)
- Saved-prompt row mapping is still in `electron/workspace-state.js` rather than the
  codec, and `loadPersistedCatalog`, `loadPersistedChatMessages` and
  `searchPersistedChatMessages` are exported only for tests. (was WSP-01,
  one-workspace-save-path.md)
- The xterm view still reads the terminal output buffer and sends resizes
  itself, outside the Terminal session owner. (was ARC14-05, review-20261114.md)
- A browser tab an agent has used stays mounted, hidden, until it is closed;
  nothing releases it when the agent's turn ends, so hidden pages keep their
  memory and CPU (`agentBrowserTabIdsByProject`).

## Performance

- No filesystem watcher: external changes to a repository are seen on the next
  volatile read, and stable facts expire on the repository context's policy.
  (was PERF-03, v0.26.0-performance.md)
- Project and chat changes still encode the whole workspace before diffing it.
  (was PERF-06, v0.26.0-performance.md)
- The turn registry keeps every byte of a running turn for replay. Bounded
  message-so-far reconnect replay was not built; it changes the host socket's
  resume contract. (was PERF-07, v0.26.0-performance.md; PERF11-01,
  review-20261111-performance.md)
- A turn's save cost grows with its length, because each step rewrites the
  whole message. Storing a message's parts as rows, so a step appends, is a
  schema change. (was SQL-03, sqlite-read-pool-write-sink.md)
- Transcript search's `LIKE` folds ASCII case only. (was SQL-01,
  sqlite-read-pool-write-sink.md)
- A project's first checkpoint capture can still pass the 20-second turn budget
  on very large projects, so that turn runs without a checkpoint.
  (was PERF11-06, review-20261111-performance.md)
- The catalog loads twice at launch (hydration, then the socket's first reset,
  45 to 105 ms). Removing the second needs catalog responses to carry the event
  cursor. (was PERF11-07, review-20261111-performance.md)
- There is no React render-count harness or DOM test environment, so the
  render savings of structural sharing, catalog rows by identity, the
  live-transcript subscription and shown-only Project resources are inferred,
  not measured. (was PERF-02, v0.26.0-performance.md; PERF11-02 to PERF11-04,
  review-20261111-performance.md)

## Code cleanup

- Nine `IdeState` members have no caller: `getActiveChat`,
  `getChatsForProject`, `setChatSort`, `setPanelSizes`, `setOutputPanelOpen`,
  `setModelSearchQuery`, `setProviderModels`, `startRunner` and `stopRunner`.
  (was ARC17-11, review-20261117.md)
- The `alreadyStreaming` message is unused in the
  locales. (was ARC17-02, review-20261117.md)
- The temporary attachment list in `packages/host/src/host/chat-attachments.js` says
  "[also passed via --image]" for images, which no adapter does.
  (was ARC14-07, review-20261114.md)
- `// @ts-check` on `packages/host/src/host/index.js` and `electron/desktop-host.js`, so
  tsc holds them to `HomeHost`, needs their existing implicit-any and
  parameter-type errors fixed first. (was ARC17-12, review-20261117.md)

## Missing automated tests

- Cover the daemon startup message when a direct listener cannot bind.
  (was ARC17-08, review-20261117.md)
- Codex's 10-second interrupt confirmation timeout through the adapter.
  (was ARC17-09, review-20261117.md)
- OpenCode one-shot text and usage stats, beyond the server module's tests.
  (was OCS-01, opencode-server.md)
- Antigravity's start report (`turn.session` resumed or reconstructed); its test
  covers only the resumed launch. (was PSD-01, provider-session-decision.md)
- Project file traversal: subtree listing and listing cancellation.
  (was PDRY-02, project-file-traversal.md)
- Project search budget: dense-line caps, exact limit versus truncation,
  partial-line cancellation and read cleanup. (was PDRY-03,
  project-search-budget.md)
- Chat transcript cache refresh races and eviction. (was PDRY-01,
  transcript-cache-ownership.md)
- Flaky tests recorded and not investigated: the `run-scheduler.test.js`
  timing test, `catalog-two-clients.host.test.ts`, `desktop-host.test.js` under load, and
  git timeouts in `packages/host/src/api/checkpoints/service.test.js`. (was PGW-01,
  project-git-writes.md; CONN-01 and CONN-06, remote-connections.md; ARC14-01
  and ARC14-04, review-20261114.md; ARC17-05, review-20261117.md; PERF11-06,
  review-20261111-performance.md)

## Manual verification

Checks that were never run. They are not features; each needs a real host,
network, platform, provider or a person looking at the running app.

### Real networks and hosts

- A real Cloudflare tunnel with a user-run `cloudflared`: turning access on,
  edge Host/Origin/cache behaviour, native pairing,
  streaming/socket continuity, approvals, sleep and network recovery, and a
  stopped connector turning the route not ready and back. Also an older desktop
  against this host and this desktop against an older host. (was CONN-08,
  remote-connections.md; ARC17-08, review-20261117.md)
- A paired HTTPS route: pairing a second desktop by code,
  revoking the device (route blocked, shown unauthorized, including when the
  catalog request is the one refused) while a host restart only cools it down.
  (was DH-18, detached-host.md; ARC17-04 and ARC17-05, review-20261117.md)
- A live reconnect over a slow or dropped link, downloading only the turn's
  tail. (was DH-05, detached-host.md)

### Platforms and packaging

- macOS and Linux packaged runs of the desktop's own host (start, reuse,
  restart, survive quit, attach to a user-started `dream-host`).
  (was DH-02 and DH-09, detached-host.md)
- `install-host.sh` on Linux and macOS, and the PowerShell installer's user
  PATH change. (was DH-04, detached-host.md)
- The systemd `--user`, launchd and Task Scheduler examples in the "Run the
  host" docs. (was DH-10, detached-host.md)
- Device credentials in the native Windows and Linux secure stores.
  (was CONN-07, remote-connections.md)
- The packaged app's window load and first paint after the startup change, and
  the development overlap of Vite and the host. (was PERF11-07,
  review-20261111-performance.md)

### Desktop launch

- Verify detached DevTools shortcuts, screenshot dispatch from webviews and
  hello view disposal on early close in Electron. Automated lifecycle tests
  cover quit cancellation, save completion and tray close. (was RP-08, refactoring-patterns.md)

- First start, a second desktop on the same workspace (the refusal dialog),
  `DREAM_HOST_MODE=in-process`, a detached host falling back, quitting with
  unsaved workspace changes, and a reload with live terminals.
  (was ARC14-06, review-20261114.md; DH-02, detached-host.md)
- The desktop bridge: the saved theme with no flash, theme and colour changes
  across a reload, Ctrl+R with a terminal running, screenshot copy/save/show in
  folder, a notification click, and window controls on
  Windows. (was DSK-01, desktop-bridge.md)

### Live providers

- Stopping a turn in Codex, OpenCode and Grok, once while it starts and
  once mid-answer. (was ARC17-09, review-20261117.md)
- Two Codex chats in two projects at once, each using the browser on its own
  project's tabs. (was ARC17-06, review-20261117.md)
- Native forks and resumes against real CLIs. (was ORCH-02,
  host-orchestration.md; PSD-01, provider-session-decision.md)
- A live turn on each provider being saved while it runs, and a long
  transcript's turn timed in the app. (was PERF11-01 and PERF11-05,
  review-20261111-performance.md)
- Real CLIs for the one-shot runs (titles, commit messages, pull request text),
  and a real `opencode` server. (was ARC14-04, review-20261114.md; OCS-01,
  opencode-server.md)

### In-app UI checks

- Check file tree selection, image switching, unsaved tab closure and PR
  drafts in light and dark themes after the panel split. `pnpm check:renderer`
  covers clipboard payloads for all four write previews in both themes.
  (was RP-02 and RP-08, refactoring-patterns.md)

- Check sending browser and diff feedback through a live provider during a
  disconnect, including draft recovery in the newly created chat. The renderer
  fixture verified busy state, keyboard handling and reuse of the chat ID.
  (was UI-04, shared-ui.md)
- Exercise the branch deletion failure after a real worktree removal in a
  disposable checkout. The shared dialog displayed only Close in the fixture
  for that state. (was UI-09, shared-ui.md)
- Check Settings → Connections, restart confirmation, code entry and
  recovery on all platforms and in both themes. (SH-03, SH-05)
- The "Waiting for you" approval indicator. (was DH-06, detached-host.md)
- Settings > Providers in light and dark: logos and marks, OpenCode tabs after
  leaving the section, refresh, enable and upgrade on one card.
  (was ARC14-08, review-20261114.md)
- Check keyboard completion, External folder browsing and the Local native
  picker in both themes. (was OPEN-01, open-project-flow.md)
- The Chats view end to end: creating, listing, swapping and deleting standalone
  chats, composer focus after each entry point, the refusal toast and Git
  features after `git init` in a converted chat. With two
  desktop windows, soft-delete the last Chat in one and check the other's terminal exits.
  (was SC-03 and SC-04, standalone-chats.md)
- The Chats view in light and dark: the sidebar (date headings, search, New
  chat, a row's menu: rename, pin, turn into project,
  archive; running, waiting and finished states), the right rail appearing
  once the chat folder has a file or a terminal or browser tab opens, a busy
  chat kept open in the background while switching, and Turn into project
  (the folder field and Browse…, a taken destination, a busy chat, the
  Project opening at its new folder). (was CV-03, CV-04 and CV-05,
  chats-view.md)
- Git panel flows: expand-all and revert in the Changes tab, refresh while a
  diff shows, commit and commit-and-push, the worktree commit dialog, a failing
  PR generation, push/pull/fetch from the footer (commit buttons disabled
  meanwhile), branch switching, creating a PR, the PR panel on open, merged and
  failing-checks branches, the branch actions menu, Git history paging, and
  both worktree finish dialogs (merge conflict, dirty worktree, unmerged branch,
  retry). (was CDR-01, changes-diffs-as-resources.md; CDG-01,
  commit-draft-and-generated-git-text.md; PGW-01, project-git-writes.md;
  GHPR-01, github-pull-requests.md; PRR-01 and GLP-01, review-20261018.md;
  ARC14-03, review-20261114.md; FWT-01, worktree-finish.md)
- Files: opening from a Claude Code read chip, a draft surviving a view switch,
  closing a dirty tab, reopening a file changed on disk, expanding and
  filtering the tree, and a chat open revealing the file. (was FES-01,
  file-editor-session.md; PFT-01, project-file-tree.md)
- Verify the four December review changes against live Hosts and provider
  CLIs. Exercise settings during reconnect, opening files after a Project
  switch, archiving a Chat while connecting and sending a picked skill during
  discovery. Automated checks use isolated fixtures. (was AR26-01..04,
  review-20261226.md)
- Chat: composer drafts (typing, picking a file, history Up/Down, sending, the +
  menu, surviving a panel unmount, both stash composers), the spinner and commit
  box for another client's turn, a streaming turn with a hidden column and a
  background project, and right-panel view switching latency. (was DRF-01,
  chat-drafts.md; ACT-01, chat-activity.md; PERF11-03,
  review-20261111-performance.md; RPN-01, right-panel-navigation.md)
- Browser panel tab operations and agent browser commands in live webviews,
  including an agent working in a background tab (panel closed, another view,
  another project) without changing the view or clearing a visible tab's
  error, screenshots of a hidden tab,
  and "Follow agent in browser". (was BTN-01 and
  PRR-01, review-20261018.md; ARC14-02, review-20261114.md)
- Settings changes that settle models (unpicking a chat's model, disabling a
  provider) and the chat sort surviving a restart. (was MSS-01,
  model-selection-settle.md; PFO-01, persisted-fields-once.md)
- Transcript pagination's load-earlier scrolling, and host git processes per
  refresh bump counted in the app. (was ORCH-03, host-orchestration.md;
  PERF11-04, review-20261111-performance.md)
