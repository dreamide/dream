# Development tools

## Run alongside the installed app

Set a separate `DREAM_DB_PATH` in the checkout's `.env` for development.
If a terminal inherited the installed app's default `dream.db` path from an
older host, `pnpm dev` uses the checkout's setting. Other database paths
supplied by the shell still take precedence.

**Settings → Connections** manages that Local database. Restart the
development host there to pick up host code changes after any active work
finishes. A header notice opens Connections when the code changes.
Choose **… → Restart** beside **This computer** to see workload counts before confirming.
Restarting the IDE reuses a running detached host.

Each app's host runs in its own process, beside its state database: with
`DREAM_DB_PATH=dev.db`, its run record and log are under `dev.db.host/run/p5/`
(`host.log`), separate from the installed app's `dream.db.host/`. The window's
own log names the host's process and log at startup. `DREAM_HOST_MODE=in-process`
runs the host inside the app again, with its output in the app's log.

The Host identity lives beside its database in `host-identity.json` or
`dev.db.host-identity.json` for a custom database. Each desktop profile has
its own `<workspace>.desktop.json` launch preference and an encrypted
`<workspace>.device-credentials` file. Use disposable profiles when testing pairing. A default Host is
local-only even when old relay settings remain. An External launch connects
directly to the selected HTTPS origin. It skips Local startup. See
[desktop setup](desktop-connections.md) for a two-computer rehearsal.

## Standalone verification

Build a runtime into a new scratch directory with
`node packages/host/scripts/build-runtime.mjs --out <scratch>/host --archive`.
Set `DREAM_TEST_HOST_RUNTIME` to that absolute Host directory and run
`pnpm test tests/integration/https-route.test.js`. The test uses OpenSSL,
a temporary HTTPS proxy, a disposable home and the bundled Node binary.
It exercises device credentials, scoped App tokens on HTTP and MCP,
restart, revocation and restoration from a stopped backup.
The separate source test uses a fake agent for a live turn and approval.
Run `node scripts/build-host-installers.mjs --out <scratch>/installers` to
build installers. The desktop builds with `pnpm package:dir`.

On Windows, after changing `build/installer.nsh` or upgrading electron-builder,
run `node scripts/test-windows-installer.mjs`. It upgrades a throwaway app while
its window and Host are running; an installed Dream is untouched.

For Cloudflare, give each independent app its own tunnel and public hostname;
connectors sharing one tunnel can send requests to different hosts. See
[Cloudflare Tunnel setup](cloudflare-tunnel.md).

## Inspect an existing app

Run `pnpm inspect:dev` in this checkout. It probes existing session manifests and
prints the reachable renderer, API, fixture URL, debugger endpoint, and log path.
`--json` produces structured output; `--logs` prints a bounded tail of the log.
It never launches a server. Separate running checkouts have separate manifests.
Older Windows/macOS/Linux builds can fall back to discovery of the existing Vite
process; they have no native log/debug metadata until a user-controlled restart.

On the next development launch, Electron publishes its session record and captures
main-process, renderer-console, and Vite output under the OS temporary `dream-dev`
directory. Logs stop accepting writes at 5 MB per session, use asynchronous I/O,
and redact common credential forms. Keep raw logs private when sharing diagnostics.

For native inspection, set `DREAM_DEVTOOLS_PORT` to an unused loopback port before
the next user-controlled development launch. `inspect:dev` reports its `/json/list`
endpoint; attach a CDP-capable browser tool to the main Dream renderer target.
The debugger is opt-in and is unnecessary for the fixture browser page.

## Offline renderer checks

Run `pnpm check:renderer` with a graphical session and the project's Electron
dependencies installed. It builds a temporary page and runs the actual React
components in a hidden, isolated Electron window. The checks cover delayed
worktree diffs, cancellation and retry, tool approvals, copying all four
write previews, Chat file opens and delayed diffs while switching Projects,
stale skill previews, sending from a remounted stash composer during skill
catalog replacement, browser picker cancellation, shell
discovery, workspace and history panel resizing, a bot's files and schedules,
and retrying a conflicted pull in both themes. Git and skill responses, browser captures and clipboard
writes stay in memory. The check needs no running server or open workspace.

## Visual fixtures

Open the fixture URL from `inspect:dev` in the browser tools. `/__dev/fixtures`
is served only by Vite's development middleware; it is absent from production.
The entry point installs an in-memory desktop bridge before importing features.
Unknown desktop operations fail explicitly, and `/api` fetches are blocked.
It does not mount IdeShell or load/save your workspace.
The page reuses index.html's font and theme definitions while omitting its boot
scripts, so its geometry uses the same fonts as the app.

The left panel is a permanent placeholder reference; the right replays a delayed
transition through the real IdeDiffViewer. Compare both row positions and total
height. Cover modified, new, deleted, long wrapped lines, and no-final-newline
cases in unified/split mode, wrap on/off, and light/dark themes. Replay after
changing controls; warm and cold worker startup have different timing.

Reproducible URLs accept `case=modified|added|deleted|eof|wrapped`,
`mode=unified|split`, `theme=light|dark`, `wrap=0|1`, and `delay=0..10000`.
Use Measure rows or call
`window.__dreamFixtures.measure()` from the browser tool. Results include each
surface's row offsets, heights, text, readiness, and recorded desktop calls.
`comparison` stays pending until highlighting is ready, then compares row offsets,
heights, and total height within one pixel. For sequential browser diagnostics,
`window.__dreamFixtures.configure({example, mode, wrap, theme})` selects a case
without navigating; read `measure()` after the browser paints the new selection.

The screenshot button drives the real screenshot toast through the fake bridge;
Show in folder only records an in-memory operation. Dialog, Select, and outline
Badge previews use the shared components. Verify keyboard focus, dismissal,
toast-action size, and contrast. OS notifications and real preload/host wiring
still require native app inspection; fixtures do not establish that behavior.

## Scratch programs and benchmarks

Vitest keeps `DREAM_DB_PATH` explicitly empty in each worker so an agent launched
by the app cannot pass the live database into host tests. Existing host tests
configure their own temporary directories; dotenv cannot override that empty key.

Run `pnpm scratch <task-name>` to allocate a task directory outside the checkout.
Write large diagnostics to files there and execute those files. The directory
includes `run-python.ps1`, which sets Python UTF-8 and preserves the exit code.
Use the native patch tool for source edits; preserve the file's existing newline
convention. This avoids nested shell quoting and cp1252 diagnostic failures.

`pnpm check:scratch` rejects root `.tmp-*`, `.twcheck.*`, and numbered `fix`/`css`
scratch programs. It also runs inside `pnpm check` and CI. Reusable tools belong
in scripts/; one-off tools belong in the task directory.

`pnpm bench:highlight` compares full and incremental highlighting for 300 lines
of TypeScript streamed in 80-character updates, after highlighter warmup. It
prints input size, update count, Node version, and elapsed milliseconds as JSON.
It is a diagnostic, not a timing assertion or an end-to-end UI latency estimate.

`pnpm bench:file-tree` measures a 10,000-file root listing loaded into the real
file-tree model. It prints the entry count, Node version, and elapsed milliseconds
as JSON, without a timing threshold. It uses an in-memory listing and does not
measure filesystem or rendering time.

`pnpm bench:workspace` runs two diagnostics with synthetic data. The first
encodes a workspace with 20 open projects and 5,000 saved chats. The second
uses an in-memory SQLite database to compare reading 40 recent messages
with all 2,000. Both report milliseconds over 40 samples after five warmups.
The host diagnostic also holds 10 simultaneous agent streams open at 2 MiB
each, samples array buffer and heap growth after garbage collection, and
measures resuming and draining all ten streams. No providers are invoked.
Use the same Node version and idle machine when comparing runs. Browser
rendering, network transport, and disk latency are outside these measurements.
