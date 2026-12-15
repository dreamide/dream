# Desktop connections

In **Settings > Connections**, use **Remote access** to configure your
[personal relay](relay.md) and choose whether to share this computer.
**Hosts** lists other machines discovered on the relay alongside SSH targets
and saved connections, including previously paired HTTPS hosts.

For SSH, choose **Add host** and enter an alias from your SSH
config, or `user@host`. Dream uses your own OpenSSH, keys and config. When it connects,
it installs the host of its own version in `~/.dream/host/versions/` there (or uploads
it, when that machine cannot download) and runs it; nothing needs installing first.
The name is optional and defaults to the target.

Each verified host has one entry with its connection methods and a single
**Connect** or **Disconnect** button. Dream keeps existing project, chat and
workspace IDs when it recognizes the same host through another route.
An offline relay listing still allows connections over SSH or HTTPS.

Dream tries saved routes in preference order. A healthy fallback
continues serving while a preferred route proves identity, authorization and
catalog readiness. Transient failures back off; revoked grants and incompatible
hosts stay blocked until explicit reconnection or pairing. Route changes recover
catalogs and turn observers without resubmitting writes.

Use the host's **More** menu to edit an SSH target, rename a machine on the
relay, or remove a route. **Remove from relay** revokes the machine's relay
registration for all clients. Other saved routes stay available. Removing
an SSH route closes its forward and leaves the host running. Removing
the whole connection removes its projects from this workspace using the existing
host-removal behavior. It does not delete the host's catalog.

Device credentials stay in the main process, encrypted by Electron safeStorage
in a private file beside the desktop's workspace database. They are not in
workspace exports or renderer state. macOS Keychain, Windows DPAPI, or a secure
Linux credential backend must be available; Linux's plaintext fallback is refused.
An imported workspace needs pairing again on a desktop without those credentials.
Every new TLS connection must pass a fresh, signed nonce proof before a pairing
secret or saved grant is sent on that same socket. Redirects and HTTP downgrade
are refused. Revocation on the host closes the device's live observers.

Arbitrary site port forwarding and the desktop browser relay require a selected
SSH route. HTTPS-only clients can work with host projects, chats, files and
terminals; a host-owned browser for them is not built yet.
