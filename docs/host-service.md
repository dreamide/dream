# Run the host

`dream-host` is Dream's host: the process that owns projects, chats, agent
CLIs, terminals and git, for Dream's desktop and browser clients. The IDE
starts a local host by default. You can also run one on a headless machine
or under your own service manager.

The runtime includes Node, the host, database migrations, terminal support
and the browser client. Agent CLIs and their credentials must already be
available to the same OS user.

## Install

Any of these installs the runtime of a Host version into
`~/.dream/host/versions/<version>/`, after checking it against its release's
`SHA256SUMS`. The Host runtimes and installers are published alongside Dream
on the `v<version>` release. A machine Dream reaches over SSH needs none of
this: Dream installs the Host version it ships there, in the same place,
when it connects.

```sh
# With Node 20.11 or later: installs on first use, then runs it.
npx dream-host@<version> serve

# macOS and Linux: links dream-host into ~/.local/bin.
curl -fsSL https://github.com/dreamide/dream/releases/download/v<version>/install-host.sh | sh
```

```powershell
# Windows: puts dream-host in %USERPROFILE%\.dream\bin and on your user PATH.
irm https://github.com/dreamide/dream/releases/download/v<version>/install-host.ps1 | iex
```

Runtimes are built for macOS on Apple silicon, Linux x64 and arm64, and
Windows x64.

## Run

```sh
dream-host serve                 # in the foreground; Ctrl+C stops it
dream-host ensure                # in the background, or reuse the running one
dream-host status                # is one running (exit 3 if not)
dream-host stop                  # stop it, flushing its writes
dream-host help                  # every command and option
```

Every option is a flag and an environment variable. A flag wins over the
variable, the variable over a setting the host saved (remote access), and that
over the default:

```sh
dream-host serve --idle-timeout 0
DREAM_HOST_IDLE_TIMEOUT=0 dream-host serve
```

## Options

The table is generated from the host's own option list
(`packages/host/src/host/options.js`); `dream-host help` prints the same.

| Flag | Environment variable | Default | What it is |
| --- | --- | --- | --- |
| `--home` | `DREAM_HOST_HOME` | `~/.dream/host` | The host's home: its run record (port, token) and log, and by default its data. |
| `--data-dir` | `DREAM_HOST_DATA_DIR` | `<home>/data` | The host's data: its identity, settings and, by default, its database. The desktop's data directory makes it the desktop's host. |
| `--database` | `DREAM_HOST_DATABASE`, `DREAM_DB_PATH` | `<data dir>/dream.db` | The state database: projects, chats and transcripts. One host runs per database. |
| `--port` | `DREAM_HOST_PORT` | a free port | The loopback port of the host's local API, for this machine's clients. |
| `--idle-timeout` | `DREAM_HOST_IDLE_TIMEOUT` | `3600` | Seconds with nothing going on (no client, terminal, turn or remote access) before the host exits; 0 never exits. |
| `--remote-port` | `DREAM_HOST_REMOTE_PORT` | remote access as saved | Serve paired devices on this loopback port, for a reverse proxy you run. Overrides the saved remote access setting. |
| `--remote-origin` | `DREAM_HOST_REMOTE_ORIGINS` | none | The public origin(s) the reverse proxy serves the remote port at. Repeat the flag, or separate them with commas. |
| `--trust-forwarded-host` | `DREAM_HOST_TRUST_FORWARDED_HOST` | `false` | Let the reverse proxy name the host in X-Forwarded-Host. |
| `--client-dir` | `DREAM_HOST_CLIENT_DIR` | the runtime's browser client | The browser client the host serves to paired devices. |
| `--owner` | `DREAM_HOST_OWNER` | `user` | Who manages the host: user for an external service or CLI, desktop for the bundled Host Manager. |
| `--diagnostics` | `DREAM_HOST_DIAGNOSTICS` | `false` | Serve terminal flow-control diagnostics (development). |


`dream-host` reads no `.env` file: give it variables in its environment.

## Dream Host Manager

Open **Settings > Connections > Manage local host…**, launch the Dream
executable with `--host-manager`, or run `pnpm host:manager` in this checkout.
The manager opens independently of the IDE. Closing its window puts it
in the tray where available. Quitting either app leaves the detached host
running. An idle host shuts down after an hour by default. Running agents,
terminals, connected clients and enabled remote access keep it alive.

The IDE attaches to a running host on its database. To use only remote
machines, clear **Start the local host when Dream opens** and stop the local
host when its work is done. You can start it again in Host Manager. Stop
and restart interrupt local agents and terminals. For hosts started with
`dream-host` or a service manager, use that same tool to stop or restart them.

## Run the local host yourself

To run the desktop's host yourself, give it the desktop's data directory:

```sh
dream-host serve --data-dir "<desktop data directory>" --idle-timeout 0
```

The desktop data directory is `~/Library/Application Support/dreamide` on macOS,
`%APPDATA%\dreamide` on Windows, and `~/.config/dreamide` on Linux. A desktop
started with `DREAM_DB_PATH` uses that database: pass the same path as
`--database`. Stop any bundled host in Host Manager first. Only one host
can use a database at a time.

`DREAM_HOST_MODE=in-process` in the desktop's environment runs the host inside
the app. This fallback shares the IDE's lifetime.

## Remote access

Remote access is optional and saved per host. To reach a headless host from a
browser, Dream Desktop, or bespoke clients without opening ports, connect it to
your own personal `@dream/relay` instance (see [Personal relay](relay.md)):

```sh
DREAM_RELAY_URL=https://relay.example.com \
DREAM_RELAY_KEY="<your DREAM_RELAY_KEY>" \
dream-host remote on --name my-server
```

Once registered, the host remembers its relay URL and per-machine token, and
reconnects automatically on startup:

```sh
dream-host remote status
dream-host remote off
dream-host remote on        # reconnects with the saved machine token
dream-host remote check
```

If you prefer exposing a host directly behind your own reverse proxy instead of
a relay, `--remote-port` and `--remote-origin` set direct remote access for
that run (`dream-host pair`, `dream-host devices`, and `dream-host revoke`
manage paired devices for direct listeners).

## Call it from an app

The Hub API (`/api/v1/`) is what an app or script calls: Projects, chats,
runs, approvals, worktrees, files and settings, with every id, folder,
model and timestamp left to the host. On this machine it takes the token in
the host's run record, `~/.dream/host/run/p1/host.json` (`port`, `token`):

```sh
# Start a run in a new folder the host makes, then wait for its answer.
curl -s -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"prompt":"Summarize the notes in this folder","project":{"kind":"example.notes"}}' \
  http://127.0.0.1:$PORT/api/v1/runs
curl -s -H "Authorization: Bearer $TOKEN" \
  "http://127.0.0.1:$PORT/api/v1/runs/<runId>?wait=60"
```

A run's `requestId`, when you send one, makes a repeated call start it once.
`GET /api/v1/events` streams changes as server-sent events. The operations
and their inputs are in `packages/host/src/api/hub/operations.js`. That token is the
host's own and can do everything. Give an app an App token instead.

### Over MCP

The same operations are MCP tools at `/api/v1/mcp` (Streamable HTTP, JSON
answers), for an agent or workflow tool that speaks MCP. Configure the
endpoint and an `Authorization: Bearer` header; for example, in an MCP
client's configuration:

```json
{
  "mcpServers": {
    "dream": {
      "type": "http",
      "url": "http://127.0.0.1:PORT/api/v1/mcp",
      "headers": { "Authorization": "Bearer dapp.…" }
    }
  }
}
```

A tool is named for its operation (`runs_start`, `runs_get`, `files_read`,
…) and takes the same input. `runs_start` answers at once with the run's
id; `runs_get` with `wait` (up to 60 seconds) answers once the run ends or
waits on an approval, so a client without streaming can follow a run. The
list is the caller's: a token without `operate` is not offered the tools
that change anything. Streams (`events`, a run's events) and removals stay
HTTP's.

### App tokens

An App token is an app's own credential. Manage tokens with the CLI or API.
For the bundled host, add `--home "<absolute path to the database>.host"`
to each command, for example `dream-host token list --home "/path/to/dream.db.host"`.

```sh
dream-host token create --name "Notes app"   # printed once: dapp.<id>.<secret>
dream-host token list
dream-host token revoke <tokenId>             # at once; its open streams close
dream-host pair --app --name "Notes app"      # a code the app exchanges for one
```

The app sends it as `Authorization: Bearer dapp.…` to the local port, or,
with remote access on, to the host's address. The host keeps only a
verifier of it. Each token carries a Grant, set by these flags:

- `--scopes view,operate,manage`: what it may do, as a paired device's
  access. Default `view,operate`.
- `--reach own|all|<projectId,...>`: which Projects exist to it. `own`, the
  default, is the Projects it creates (by kind: `{"project":{"kind":…}}`)
  and the worktrees it makes of them; their chats, delegated tasks
  included, are in them. Every other Project is not listed, not found and
  sends it no events. A token that names Projects reaches those and cannot
  make one.
- `--ceiling ask|auto-accept-edits|full-access`: the most a run it starts
  may do, whatever the run asks for, delegated tasks included. Default
  `auto-accept-edits`.
- `--origins https://app.example.com,...`: web pages at these origins may
  use it from a browser, with the bearer token only (never a cookie). None
  by default.
- `--expires <ISO date>`: when it stops working. None by default.

A token that reaches only some Projects may call only the Hub API
(`/api/v1/`). The rest of the API takes any folder by path, so it needs
`--reach all`; the routes for this machine alone (such as `/api/host-info`)
answer no token. Live updates come from `GET /api/v1/events`, not the host
socket.

What reach does not protect: it limits what the API does for a token. It is
not a sandbox. The agent a run starts still runs as the host's user and can
read and write what that user can; the ceiling is what bounds it. A token
with `full-access` can therefore reach anything on the machine through its
agent, whatever its reach. Give an app the lowest ceiling it can work with.
A token with `--reach all` can also use the rest of the API, terminals
included, which no ceiling bounds: give it only to an app you would trust
with full access.

## Keep it running

Run `dream-host serve` under your operating system's service manager, with the
idle timeout off and restart on failure. These are starting points; adjust the
path to `dream-host` and add the variables your agent CLIs need.

### Linux (systemd, per user)

Run these commands as the user who owns the projects and agent credentials.
Stop any foreground or detached host using the same data before installing.

```sh
dream-host service install --dry-run  # preview the unit
dream-host service install            # enable and start it
systemctl --user status dream-host
loginctl enable-linger "$USER"        # optional, start at boot before login
```

Dream writes `dream-host.service` under `$XDG_CONFIG_HOME/systemd/user`
(normally `~/.config/systemd/user`). The unit runs the current runtime's
`serve --idle-timeout 0` and restarts on failure. Use
`systemctl --user edit dream-host` to set additional environment variables.
To switch runtimes, uninstall the unit and install it with the new version.

To stop, disable and remove the service while keeping your host data:

```sh
dream-host service uninstall
```

`service add` and `service remove` are aliases for install and uninstall.
For a relay server, see [the relay service commands](relay.md#linux-systemd-service).

### macOS (launchd)

`~/Library/LaunchAgents/dream-host.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dream-host</string>
  <key>ProgramArguments</key>
  <array>
    <string>/Users/you/.local/bin/dream-host</string>
    <string>serve</string>
    <string>--idle-timeout</string><string>0</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
</dict>
</plist>
```

```sh
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/dream-host.plist
```

### Windows (Task Scheduler)

In PowerShell, a task that starts at logon without a console window
(`S4U` runs it in the background as you, without storing your password):

```powershell
$action = New-ScheduledTaskAction -Execute "$HOME\.dream\bin\dream-host.cmd" -Argument "serve --idle-timeout 0"
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType S4U
$settings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit 0
Register-ScheduledTask -TaskName "Dream host" -Action $action -Trigger $trigger -Principal $principal -Settings $settings
```

These examples have not all been run on every OS; check the host answers with
`dream-host status` after setting one up.

## Update

Install the new version (above). For a Linux service installed by Dream, run
`dream-host service uninstall` followed by `dream-host service install` with
the new runtime. Otherwise restart the host, unit or task. A version whose
storage format changed needs the same version of Dream's desktop.

## Remove a service from Dream 0.30 or 0.31

On Linux, a current `dream-host service uninstall` also recognizes the
default user unit from these versions. To remove one manually:

- Linux: `systemctl --user disable --now dream-host`, then delete
  `~/.config/systemd/user/dream-host.service`.
- macOS: `launchctl bootout "gui/$(id -u)/ai.dreamdream.dream-host"`, then
  delete `~/Library/LaunchAgents/ai.dreamdream.dream-host.plist`.
- Windows: `schtasks /End /TN "Dream host"` and
  `schtasks /Delete /TN "Dream host" /F`, then delete `service.vbs` and
  `service-task.xml` in the host home (`%USERPROFILE%\.dream\host`).

The host's data, identity and paired devices are untouched. Its retained
runtimes in `<host home>/service-runtimes` can be deleted.
