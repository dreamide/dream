# Independent local host management

Direction change (2026-12-27). Use [One Host per Dream client](../../desktop-connections.md)
for implementation. It supersedes HM-01 and HM-02's sharing and remote
workspace design. SH-03 selects Local or one direct External Host at
startup. SH-05 retains independent local lifecycle controls.
The original scope below records the earlier work.

## HM-01: Use hosts in the IDE

Status: superseded by [one Host per desktop](../../desktop-connections.md).

Problem and trigger: signing into a relay can publish this computer and signing out clears its host registration. The IDE also offers integration credentials beside the hosts a person can open.

Agreed scope: one Hosts list for local, SSH, saved and discovered hosts. Keep relay sign-in on the client. Move sharing to a separately launched manager. Hide app tokens while preserving credentials, the API and CLI.

Completion criteria: connecting, changing and disconnecting a client relay never changes local sharing. Local management is reachable without a relay. Existing remote connections remain usable.

## HM-02: Manage the local host independently

Status: local lifecycle implemented. Sharing now requires an operator-managed
[direct listener](../../host-service.md#remote-access).

Agreed scope: bundle a separate Dream Host Manager with the desktop. Reuse the installed host daemon, data, identity and CLI operations. Offer explicit start, stop, restart, status, logs and sharing. Preserve external service ownership and the in-process fallback. Keep ordinary local startup effortless and allow remote-only use.

Completion criteria: quitting the IDE leaves detached work running. A manager can operate without a workspace or IDE window. Sharing requires explicit action, can be disabled after client sign-out, and respects proxy overrides. A remote workspace can open without starting a local daemon.

Validation: automated lifecycle checks passed. Remaining platform checks are in
the [release backlog](../backlog.md#single-host-release-checks).

The original scope above is retained for historical context.
