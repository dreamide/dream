# Run the host

`dream-host` is Dream's host: the process that owns projects, chats, agent
CLIs, terminals and git, for Dream's desktop and browser clients. The desktop
runs one for you; run it yourself to keep agents working without the desktop
window, on a headless machine, or under your own service manager.

The runtime includes Node, the host, database migrations, terminal support
and the browser client. Agent CLIs and their credentials must already be
available to the same OS user.

## Install

Any of these installs the runtime of a Host version into
`~/.dream/host/versions/<version>/`, after checking it against its release's
`SHA256SUMS`. The Host has its own version, apart from Dream's: each Host
version is released once, as `host-v<version>`, and a Dream release names
the Host version it ships. A machine Dream reaches over SSH needs none of
this: Dream installs the Host version it ships there, in the same place,
when it connects.

```sh
# With Node 20.11 or later: installs on first use, then runs it.
npx dream-host@<version> serve

# macOS and Linux: links dream-host into ~/.local/bin.
curl -fsSL https://github.com/dreamide/dream/releases/download/host-v<version>/install-host.sh | sh
```

```powershell
# Windows: puts dream-host in %USERPROFILE%\.dream\bin and on your user PATH.
irm https://github.com/dreamide/dream/releases/download/host-v<version>/install-host.ps1 | iex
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
| `--idle-timeout` | `DREAM_HOST_IDLE_TIMEOUT` | `3600` | Seconds with nothing going on (no client, terminal, turn, Bot schedule or remote access) before the host exits; 0 never exits. |
| `--remote-port` | `DREAM_HOST_REMOTE_PORT` | remote access as saved | Serve paired devices on this loopback port, for a reverse proxy you run. Overrides the saved remote access setting. |
| `--remote-origin` | `DREAM_HOST_REMOTE_ORIGINS` | none | The public origin(s) the reverse proxy serves the remote port at. Repeat the flag, or separate them with commas. |
| `--trust-forwarded-host` | `DREAM_HOST_TRUST_FORWARDED_HOST` | `false` | Let the reverse proxy name the host in X-Forwarded-Host. |
| `--client-dir` | `DREAM_HOST_CLIENT_DIR` | the runtime's browser client | The browser client the host serves to paired devices. |
| `--owner` | `DREAM_HOST_OWNER` | `user` | Who started the host: user, or desktop for the host a desktop starts and stops itself. |
| `--diagnostics` | `DREAM_HOST_DIAGNOSTICS` | `false` | Serve terminal flow-control diagnostics (development). |


`dream-host` reads no `.env` file: give it variables in its environment.

## The desktop's host

The desktop uses the host running on its own data, whoever started it, and
otherwise starts one:

- **A host the desktop started** runs in its own process and stops when you
  quit Dream. Restarting Dream restarts it.
- **A host you started** with `dream-host` on the desktop's data is used as it
  is and keeps running when you quit Dream. Restart it where it runs.

To run the desktop's host yourself, give it the desktop's data directory:

```sh
dream-host serve --data-dir "<desktop data directory>" --idle-timeout 0
```

The desktop data directory is `~/Library/Application Support/dreamide` on macOS,
`%APPDATA%\dreamide` on Windows, and `~/.config/dreamide` on Linux. A desktop
started with `DREAM_DB_PATH` uses that database: pass the same path as
`--database`. Start it before the desktop, or quit the desktop first: one host
runs per database.

`DREAM_HOST_MODE=in-process` in the desktop's environment runs the host inside
the app instead; `auto` (or unset) does the above. The desktop always has a host
of its own.

## Remote access

Remote access is a saved setting of the host. While a host runs, turn it on
once, and it is applied every time the host starts:

```sh
dream-host remote on --tailscale          # or: --cloudflare --origin https://dream.example.com
dream-host pair                           # a one-time pairing code
dream-host devices                        # paired devices; revoke <id> ends one
```

`dream-host serve --pair` prints a pairing code as soon as the host listens.
Enter it, with the host's address, on the other computer; it works once and
expires after ten minutes. With your own reverse proxy, `--remote-port` and `--remote-origin`
set remote access for that run instead of the saved setting; Settings then
shows it as set by those options and cannot change it.

See [Cloudflare Tunnel](cloudflare-tunnel.md) for public HTTPS access without a
VPN. Pairing always controls device access.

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

An App token is an app's own credential. Make one while the host runs, or
in Settings > Connections:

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
A token with `--reach all` can also use the rest of the API, terminals and
Bots included, which no ceiling bounds: give it only to an app you would
trust with full access.

## Always-on bots

A bot's schedules fire on the host that keeps the bot, and only while that
host runs. The bot's Schedules tab says where each bot runs and what that means
for its schedules.

- **On this computer, with the desktop's host.** Schedules fire while that
  host runs. When you close the window, Dream asks its host whether any
  schedule will run; if one will, Dream keeps running in the tray (the menu
  bar on macOS) with its host, and you open or quit it from there. On Linux,
  where a desktop may show no tray icon, the window is minimized instead,
  with a tray icon where there is one. Quitting Dream stops a host it
  started, and the schedules wait until Dream opens again: a schedule missed
  meanwhile runs once or records the miss, as it is set, and never replays
  the backlog. A host you started yourself keeps running when you quit
  Dream; to keep the schedules firing after you quit, run the desktop's host
  yourself (above), under your service manager (below).
- **On a machine Dream reaches over SSH.** Dream starts `dream-host ensure`
  there, which keeps running after Dream disconnects. A host with a schedule
  on never counts as idle, so it stays up until that machine restarts. To
  survive a restart, run `dream-host serve` there under its service manager,
  as the same user, so it uses the same data. Dream installs that host at
  `~/.dream/host/versions/<version>/bin/dream-host`; point the service at
  it, or at a `dream-host` you installed yourself. Stop the running one with
  `dream-host stop` before starting the service: one host runs per data
  directory.
- **On a paired host** (a `dream-host serve` you reach over remote access).
  Schedules fire whenever that host runs, whatever Dream does on this
  computer.

A host counts a schedule that will run as something going on, so
`--idle-timeout` never stops a host that owns one; with no schedule on, the
idle timeout applies as before.

## Keep it running

Run `dream-host serve` under your operating system's service manager, with the
idle timeout off and restart on failure. These are starting points; adjust the
path to `dream-host` and add the variables your agent CLIs need.

### Linux (systemd, per user)

`~/.config/systemd/user/dream-host.service`:

```ini
[Unit]
Description=Dream host

[Service]
ExecStart=%h/.local/bin/dream-host serve --idle-timeout 0
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
Restart=on-failure

[Install]
WantedBy=default.target
```

```sh
systemctl --user daemon-reload
systemctl --user enable --now dream-host
loginctl enable-linger "$USER"   # start at boot, not only at login
```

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

Install the new version (above), then restart the host: `dream-host stop`
and start it again, or restart the unit or task. A version whose storage
format changed needs the same version of Dream's desktop.

## Remove a service from Dream 0.30 or 0.31

Those versions could install the host as a service themselves; Dream no
longer manages services. To remove one:

- Linux: `systemctl --user disable --now dream-host`, then delete
  `~/.config/systemd/user/dream-host.service`.
- macOS: `launchctl bootout "gui/$(id -u)/ai.dreamdream.dream-host"`, then
  delete `~/Library/LaunchAgents/ai.dreamdream.dream-host.plist`.
- Windows: `schtasks /End /TN "Dream host"` and
  `schtasks /Delete /TN "Dream host" /F`, then delete `service.vbs` and
  `service-task.xml` in the host home (`%USERPROFILE%\.dream\host`).

The host's data, identity and paired devices are untouched. Its retained
runtimes in `<host home>/service-runtimes` can be deleted.
