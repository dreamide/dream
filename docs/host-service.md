# Run the host

`dream-host` owns Projects, chats, agent processes, terminals and Git.
The desktop starts a local Host by default. You can also run one under
your own service manager. The standalone runtime includes Node, database
migrations and terminal support. Install agent CLIs and credentials for the
same OS user. The Host serves APIs for native clients and independent apps.

## Install

Any of these installs the runtime of a Host version into
`~/.dream/host/versions/<version>/`, after checking it against its release's
`SHA256SUMS`. The Host runtimes and installers are published alongside Dream
on the `v<version>` release. Install and update each Host on its computer.

```sh
# With Node 20.11 or later: installs on first use, then runs it.
npx dream-host@<version> serve

# macOS and Linux: links dream-host into ~/.local/bin.
curl -fsSL https://github.com/umami-software/dream/releases/download/v<version>/install-host.sh | sh
```

```powershell
# Windows: puts dream-host in %USERPROFILE%\.dream\bin and on your user PATH.
irm https://github.com/umami-software/dream/releases/download/v<version>/install-host.ps1 | iex
```

Runtimes are built for macOS on Apple silicon, Linux x64 and arm64, and
Windows x64.

On Windows, Task Manager's **Details** tab lists the background Host as
`dream-host.exe` and the desktop as `Dream.exe`. Match the PID in Host settings
or `dream-host status` to identify a specific Host when several are running.

## Run

```sh
dream-host serve                 # in the foreground; Ctrl+C stops it
dream-host ensure                # in the background, or reuse the running one
dream-host status                # is one running (exit 3 if not)
dream-host stop                  # stop it, flushing its writes
dream-host help                  # every command and option
```

A command-line flag overrides its environment variable. Otherwise the default applies.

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
| `--idle-timeout` | `DREAM_HOST_IDLE_TIMEOUT` | `3600` | Seconds with nothing going on (no client, terminal, turn, schedule or remote access) before the host exits; 0 never exits. |
| `--remote-port` | `DREAM_HOST_REMOTE_PORT` | off | Serve devices and apps on this loopback port behind your reverse proxy. Requires --remote-origin. |
| `--remote-origin` | `DREAM_HOST_REMOTE_ORIGINS` | none | The public origin(s) the reverse proxy serves the remote port at. Repeat the flag, or separate them with commas. |
| `--trust-forwarded-host` | `DREAM_HOST_TRUST_FORWARDED_HOST` | `false` | Let the reverse proxy name the host in X-Forwarded-Host. |
| `--owner` | `DREAM_HOST_OWNER` | `user` | Who manages the host: user for an external service or CLI, desktop for the bundled Host. |
| `--diagnostics` | `DREAM_HOST_DIAGNOSTICS` | `false` | Serve terminal flow-control diagnostics (development). |


`dream-host` reads no `.env` file: give it variables in its environment.

## Local Host controls

Open **Settings → Connections**, or use the connection screen when a Host
cannot be reached. In either mode **This computer** shows whether its Host is
running and its version. Its **…** menu can start, restart or stop the Host
and show its log. **Restart** and **Stop** list the active turns, terminals,
clients and schedules before you confirm. The desktop checks
the running bundled Host against its protocol, version and code. A header
notice opens Connections when a restart is recommended. A Host from
before build tracking can report an unknown build until its first restart.
Finish active work and confirm **Restart** when ready.

Closing Dream leaves the detached Host running. An idle host shuts down
after an hour by default. Running agents, terminals, connected clients,
enabled remote access and a bot's active schedules keep it alive.

The IDE attaches to the running Host that owns its database. For manual
startup, turn off **Start local host automatically** in Connections. External mode
skips Local startup automatically. Stop and restart interrupt agents and
terminals. For a separately managed Host, use the CLI or service that
started it to stop or restart it.

## Remote Host controls

In **Settings → Connections**, the connected External Host shows its version.
With **manage** access, its **…** menu can restart or stop a detached Host
started by Dream or `dream-host ensure`, or a Host run by the current Dream
Linux service.
App tokens cannot perform these actions. Foreground hosts and other service
managers retain control of their own processes.

Restart and stop disconnect all clients and interrupt running turns and
terminals. Dream tries to reconnect after restart. After stop, start the
Host again on its machine. A stopped Host cannot receive a start request.
Older Hosts need an update for these controls. An existing Dream systemd
unit needs `Environment=DREAM_HOST_LAUNCHER=systemd` under `[Service]` and
the generated `Restart=on-failure` policy. Apply the change at the next
service restart.

## Run the local host yourself

To run the desktop's host yourself, give it the desktop's data directory:

```sh
dream-host serve --data-dir "<desktop data directory>" --idle-timeout 0
```

The desktop data directory is `~/Library/Application Support/dream` on macOS,
`%APPDATA%\dream` on Windows, and `~/.config/dream` on Linux. A desktop
started with `DREAM_DB_PATH` uses that database: pass the same path as
`--database`. Stop any bundled host in Dream first. Only one host
can use a database at a time.

On upgrade, Dream renames the old `dreamide` folder to `dream` once its
databases are idle. Quit all Dream windows and stop the local Hosts, including
development Hosts, before relaunching to complete the move. Update any service
configuration that points to the old folder. Dream keeps using the old folder
while it contains legacy Git worktrees. If both folders contain Dream data,
Dream uses `dream` and leaves `dreamide` untouched.

`DREAM_HOST_MODE=in-process` in the desktop's environment runs the host inside
the app. This fallback shares the IDE's lifetime.

## Remote access

Local access is the default. Direct access needs both a dedicated loopback
port and at least one explicit public origin. Configure your HTTPS reverse
proxy to preserve the public hostname, pass WebSockets and stream responses.
Publish only the dedicated port. Never expose the local operator API.

```sh
dream-host serve --remote-port 5410 --remote-origin https://dream.example.com
```

This example uses the CLI's own database. To share an existing desktop,
[keep its database, identity and files](desktop-connections.md) and run
one writer. See also [Cloudflare Tunnel](cloudflare-tunnel.md). With a
custom `--home`, repeat it on every command that targets this process.

```sh
dream-host remote status
dream-host remote check
dream-host pair --name Laptop
dream-host devices
dream-host revoke <sessionId>
```

On the other desktop, choose **Settings → Connections → Add Host**.
Enter the printed HTTPS origin and choose **Continue**. If prompted, enter
the single-use code and select **Connect**. A device
with operating access can run commands as the Host user. Pair only trusted
devices. To disable remote access, restart without the remote flags or their
environment equivalents. Stop any old [relay service](relay.md) separately.

## Call it from an app

The Hub API (`/api/v1/`) is what an app or script calls: Projects, chats,
runs, approvals, worktrees, files and settings, with every id, folder,
model and timestamp left to the host. On this machine it takes the token in
the host's run record, `~/.dream/host/run/p5/host.json` (`port`, `token`):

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
idle timeout off and restart on failure. Adjust the launcher path and add
the variables your agent CLIs need. **A service with no path overrides
opens the CLI's own database in `~/.dream/host/data`.** To share an existing
desktop, stop its writer and keep the tested `--home`, `--data-dir`,
`--database`, `--remote-port` and `--remote-origin` arguments or environment
equivalents in the service. Verify the Host ID and a known chat after login.
Keep both remote options absent for a local-only Host.

### Linux (systemd, per user)

Run these commands as the user who owns the projects and agent credentials.
Stop any foreground or detached host using the same data before installing.
The install command starts the unit immediately. For a shared desktop,
create `~/.config/systemd/user/dream-host.service.d/override.conf` first
(under `$XDG_CONFIG_HOME` if set). Use your own absolute paths and origin.

```ini
[Service]
Environment="DREAM_HOST_HOME=/home/you/.dream/studio"
Environment="DREAM_HOST_DATA_DIR=/home/you/.config/dream"
Environment="DREAM_HOST_DATABASE=/home/you/.config/dream/dream.db"
Environment="DREAM_HOST_REMOTE_PORT=5410"
Environment="DREAM_HOST_REMOTE_ORIGINS=https://dream.example.com"
```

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

### macOS (launchd)

For the [shared Studio example](desktop-connections.md), put the following
in `~/Library/LaunchAgents/dream-host.plist`. Replace `/Users/you` with
your absolute home path and set your proxy origin. This runs at login.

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
    <string>--home</string><string>/Users/you/.dream/studio</string>
    <string>--data-dir</string><string>/Users/you/Library/Application Support/dream</string>
    <string>--database</string><string>/Users/you/Library/Application Support/dream/dream.db</string>
    <string>--idle-timeout</string><string>0</string>
    <string>--remote-port</string><string>5410</string>
    <string>--remote-origin</string><string>https://dream.example.com</string>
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
dream-host status --home "$HOME/.dream/studio"
dream-host remote check --home "$HOME/.dream/studio"
```

### Windows (Task Scheduler)

This PowerShell example starts a local-only CLI Host at logon. To share a
desktop, add the tested arguments to `-Argument`. The task runs without a console window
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

This desktop requires protocol 6. Check `dream-host version` and compare
`dream-host status` on the running service. Save work and finish active
turns. Stop the old service before changing versions. Install the update,
then start the Host with the same home, data directory and database.
For a Linux unit generated by Dream, preserve your overrides and use the
old runtime's `service uninstall` before `service install` on the new one.
Recheck the Host ID and remote status. An older Host keeps running until
stopped. A new binary cannot disable its relay registration.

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
