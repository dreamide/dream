# Workspace and host reliability

## REL-01: Protect user data

Status: implementing

Relay workspace binding, host save serialization and UTF-8 signature preservation implemented. TypeScript passed, 18 focused tests passed and 2 skipped. Live machine handoff remains unverified.

MCP settings now target a connected host. Submitted runs use host definitions, and the workspace stops writing server values. Copy opens a disabled draft with destination-specific arguments and secrets omitted. Existing clients sending inline servers must upgrade.

Scope and criteria: bind relay navigation to one machine for the lifetime of the workspace. Serialize file saves, protect dirty files during refresh, project close and quit, and offer conflict recovery without persisting drafts across restarts. Require confirmation of branch transcript writes. Use per-host MCP settings with explicit copying of definitions and destination-specific secrets. Keep secrets out of ordinary persistence.

Dirty file tabs survive disappearance. Project close, desktop quit, reload and navigation check drafts before teardown. Browsers use their native unload prompt. A failed save offers a draft download, and conflicts offer comparison, reload or a write conditional on the reviewed version. 59 focused tests and TypeScript passed. Native close and tray behavior still need a live check.

Branches now await host transcript acknowledgement. A failed branch seed stays protected and is retried before submission. 136 catalog, chat and transcript tests passed with TypeScript.

## REL-02: Synchronize workspaces

Status: implementing

Catalog baselines exclude generated chats, failed deletes are retried at the next save, and reconnect refreshes cached messages and unloaded counts.

Scope and criteria: recover missed transcript changes on reset, retain failed deletes and saves, and distinguish generated drafts from host-confirmed chats. Use transactional browser writes and synchronize shared workspace changes across tabs, preserving independent focus, scroll and drafts.

Workspace writes now coalesce and advance the baseline on acknowledgement. Failures retry five times with backoff and stay available for the next edit. Browser read-modify-write is transactional and merges changes against the tab's base. TypeScript and 35 workspace checks passed, including raw legacy settings round trips.

Same-profile browser tabs listen on their workspace database's channel. They apply committed project order, visibility, layout, prompt and client preference changes. Focus remains local. Projects with unsaved files or open terminal sessions stay open in the affected tab. TypeScript and 213 focused tests passed. A live two-tab check remains.

## REL-03: Bound long-session costs

Status: implementing

Paged refresh retains the earliest requested cursor instead of accumulating an overlapping page per update.

Scope and criteria: preserve the requested transcript boundary on refresh and file encoding on save. Establish repeatable performance measurements for heavy use (10 active agents, 20 open projects and 5,000 saved chats). Assess replay memory, hidden browser lifecycle, workspace encoding and transcript serialization.

Validation: use installed checks and existing tests. No new tests, dev server or push. Commit each verified batch independently. Keep unrelated edits out of commits.

Recovery: docs/architecture/tasks/reliability.md, REL-01 through REL-03. Record progress below. Three-way merge and file watching follow the basic conflict workflow.
