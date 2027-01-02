# Retire Dream Relay

The desktop and Host no longer register with a relay, discover machines,
open SSH tunnels or serve the browser IDE. A current Host ignores old relay
settings. Upgrading one installation cannot stop other running daemons,
delete their registrations, revoke their credentials or clear browser data.

1. Inventory old installations and services before removing any binaries.
   Save work, finish active runs and record the data directory, database,
   identity and service owner of each Host.
2. While the old Host is running, choose **Stop sharing** and then **Forget
   relay** in the old Host Manager. For a CLI-managed Host, use its original
   binary and run `dream-host remote off --home "$RUN_HOME"`. Set `RUN_HOME`
   to the actual run home. For a bundled Host it is the absolute database
   path with `.host` appended, for example `/path/to/dream.db.host`.
   Check `dream-host status --home "$RUN_HOME"` before making changes.
   Review separate credentials with `dream-host devices --home "$RUN_HOME"`
   and `dream-host token list --home "$RUN_HOME"`. Revoke unused access.
3. Remove the old registration at the relay, revoke or rotate relay keys and
   remove old secrets from services and credential stores. Stop the Host with
   its original manager or service and back up its data privately. Older
   backups can contain live credentials in `relay-access.json` and resume
   sharing when restored with an old version. Keep those restores offline.
4. For a dedicated systemd relay unit, an administrator can run
   `sudo systemctl disable --now dream-relay.service`. Retire its proxy,
   DNS route and startup configuration as appropriate. Archive any required
   data privately before removing legacy configuration or browser storage.
5. Install a protocol 6 Host and follow the [single-Host migration](desktop-connections.md).
   Use a direct HTTPS origin and new device code. Verify each client before
   deleting backups. The replacement Host stays local unless the operator
   explicitly configures its remote listener.
