# Switching Hosts

Dream starts in **Local** mode. It uses the Host on this computer, starting
one when necessary unless automatic startup is off. Open
**Settings → Connections → Add Host**. Enter an optional name and an
HTTPS origin such as
`https://dream.example.com`, and select **Continue**. If Dream asks for a
one-time code, enter it and select **Connect**. Open **How do I get a code?**
for the pairing commands. Dream checks the connection before
asking you to finish or save editor work. Cancelling keeps the current
workspace. Dream keeps the current view on screen until the next one is ready.

Use the title bar menu to switch to **Local** or another Host shown there.
It appears when it has an External Host to show or one is in use.
Dream opens the last successfully selected Host on launch. Only one Host
is active at a time. The desktop restores each Host’s own layout. Two
addresses verified as the same Host share that layout.

In **Settings → Connections**, **Connected** marks the active Host.
Choose **Switch** to use another Host. The **…** menu of **This computer**
and the active External Host can restart or stop it. Dream lists what that
would interrupt before you confirm.
**Start local host automatically** applies when Dream opens in Local mode.

Choose **… → Disable** to keep a saved Host without offering it. It leaves the
title bar menu and cannot be switched to until you choose **… → Enable**.
Disabling does not stop the Host. To disable the active Host, switch away first.
Choose **… → Edit** to change the name without switching.
Changing the address connects to the new destination and requires pairing.
To remove a saved connection, first switch away, then choose **… → Delete**. This
removes its saved connection and local pairing. It leaves the layout,
Host history and running jobs intact. To revoke the device on the Host,
use the revoke command below.

If startup fails, the connection screen offers the same list of Hosts and a
theme selector. You can correct the address, pair or switch to Local.
External never starts Local automatically.

## Settings

Settings is one list. While this computer is the only one you use, nothing
outside **Connections** mentions a Host. Once the title bar shows an External
Host or one is in use, a label such as **On studio** marks what belongs to the
Host selected in the title bar. Switch Hosts there to see another's settings.

Labelled settings are providers, skills, MCP servers, archived chats, the
defaults under **Chat** and the terminal shell under **General**. Everything
else applies across all Hosts on this desktop: appearance, language, chat
display and sorting, notifications, keyboard shortcuts, saved prompts and
connections. On upgrade, Dream uses your Local preferences when available and
adds each workspace's existing prompts the first time you open it.

The Host keeps its defaults, enabled models and MCP servers for every client.
This desktop keeps the terminal shell and the number of days before chats are
archived, separately for each Host.

A device paired without `manage` can view a Host's settings but not change
them, and Dream shows those controls as read-only. To gain access, run
`dream-host revoke <sessionId>` on the Host, then reconnect with a code
generated with `--scopes view,operate,manage`.

The Host owns Projects, checkouts, chats, running agents, terminals and CLI
credentials. Each desktop remembers its own tabs, panels and splits for
each Host. Two copies of the same repository on different Hosts have
separate histories. To follow the same turn, use the same running Host.

## Share a Mac Studio's existing history with a MacBook

1. On the Studio, check which database the desktop actually uses. The
   installed default is `~/Library/Application Support/dream/dream.db`.
   A custom `DREAM_DB_PATH` takes precedence. Record the absolute database
   path and data directory. Check **Local** for a known Project and chat.
2. Finish active turns, save drafts and stop terminal jobs before changing
   ownership. [Disable legacy sharing](relay.md) while the old Host is
   running, if applicable. In **Connections**, turn off **Start local host automatically**.
   Choose [**… → Stop**](host-service.md#local-host-controls) to stop the bundled Host, or stop a
   separately managed Host through its service. Quit the desktop. Back up
   the stopped data, Host identity and MCP secrets together as described
   under [recovery](#upgrade-and-recovery).
3. Install a [compatible Host](host-service.md#install) as the same OS user.
   Configure a reverse proxy with a stable HTTPS origin, WebSockets and
   unbuffered streaming. Forward to the dedicated remote loopback port only.
   See [Cloudflare Tunnel](cloudflare-tunnel.md) for one option. Never publish
   the operator listener, its token or the desktop's internal port.
4. Start one writer on the Studio. This example uses a dedicated run
   directory so CLI commands can target it unambiguously. Substitute the
   actual paths and origin. A blank data directory creates a new Host.
   Keep the terminal open for this test. For regular use, stop the test
   process and [configure launchd](host-service.md#macos-launchd) with
   the same arguments. Repeat the checks below after that change.

   ```sh
   DATA="$HOME/Library/Application Support/dream"
   RUN_HOME="$HOME/.dream/studio"
   dream-host serve --home "$RUN_HOME" --data-dir "$DATA" \
     --database "$DATA/dream.db" --idle-timeout 0 \
     --remote-port 5410 --remote-origin https://dream.example.com
   ```

5. In another Studio terminal, check the same process and public route.
   Compare the Host ID in `status` with the startup log and check the
   data directory in that log against your command. Open the Studio
   desktop in **Local** mode. It attaches to the writer holding that database.
   Confirm the known chat is present before generating a code.

   ```sh
   RUN_HOME="$HOME/.dream/studio"
   dream-host status --home "$RUN_HOME"
   dream-host remote check --home "$RUN_HOME"
   dream-host pair --home "$RUN_HOME" --name MacBook
   ```

6. On the MacBook, select **Add Host** as above. Enter the single-use code
   in Dream. The desktop verifies the Host and stores an
   encrypted device credential. For later launches, keep the Studio awake
   and online. An offline or refused Host offers recovery without switching
   to a new local database. If the identity changes, verify the origin,
   database and key on the Studio before trusting a replacement.
7. Search an older message on both machines. Start a turn on the Studio and
   open that chat on the MacBook. Disconnect and reconnect the MacBook,
   then reply once in the same chat. Check the run history and checkout on
   both machines. Change the split on only one desktop. Quit and relaunch
   each desktop to check the layouts. Closing a desktop leaves the detached
   Host and its work running.

Use `dream-host devices --home "$RUN_HOME"` and
`dream-host revoke <sessionId> --home "$RUN_HOME"` on the Studio to end a
device's access. If the desktop is open, follow the connection button in
the disconnected chat to **Settings → Connections**. Enter a fresh
code after selecting **Reconnect** next to its address.
You can stay in External mode throughout.

The default pairing grants `view` and `operate`. To let a trusted desktop
update provider CLIs and manage Host settings, generate its code with
`dream-host pair --home "$RUN_HOME" --scopes view,operate,manage`.
Give independent apps [App tokens](host-service.md#app-tokens) with their
own Grants.

## What changes in External

Open folders by their path on the Host. Git, agents and terminals run there.
Local OS editors, file reveal, loopback previews and lending the desktop's
browser to an agent are Local features. Use an accessible HTTP(S) URL for
a preview. Git's own use of SSH is unaffected.

## Upgrade and recovery

This desktop requires **Host protocol 6**. Check `dream-host version` and
`dream-host status` on the Host. The desktop never installs or upgrades an
External service. An older daemon can keep serving its previous clients,
including a retired relay, until its owner stops it. See [retiring existing
services and credentials](relay.md). Finish active work before confirming a
restart of an older bundled Host in Dream. A separately managed
Host must be stopped and upgraded through its original service or CLI.

The first launch defaults to Local. The desktop locks the workspace and
automatically backs up a mixed layout under `backups/` beside the database.
The converted Local layout keeps local Projects and
settings. To reconnect, select the original Host's direct HTTPS origin. Only
rows matching a verified Host ID and fingerprint can seed a new External
layout. An ambiguous match starts a fresh layout. An empty layout does
not delete Host history. Browser data and legacy registrations stay in place.

To roll back, close all desktops using the profile, stop all writers on the
Host and take a separate copy of the current files. Use the matching app
and Host versions. Restore a consistent set of the database, identity
(`host-identity.json` or `<custom database>.host-identity.json`), MCP secrets
(`host-secrets.json` or `<custom database>.host-secrets.json`), managed
files, workspaces and profile from the same backup. Keep the launch
preference `<workspace>.desktop.json` with the encrypted device store
`<workspace>.device-credentials` on the original desktop. If restored
credentials are unavailable, pair again. Keep SQLite sidecars with
their own snapshot. Never reuse a newer WAL with a restored file.
A mixed workspace backup alone restores only the old layout under the old
desktop, as `dream.workspace.db` or its custom equivalent. It cannot restore
chats or a checkout. Start one Host, verify its identity and history, then
reconnect clients. Keep backups private.
