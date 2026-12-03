# Bots

Persistent, named agents that live on a Host. Each has its own instructions,
memory, conversation and run history, and can work on a schedule while
nobody is watching. Similar products: Grok Bot, Meta Muse and ChatGPT Dots.

Status of the whole document: implementing.

Agreed scope (user, 2026-12-02): implement BOT-01 to BOT-11 as written, with
the recommendation taken on every decision D1 to D5, committing after each
task.

## Decisions

| ID | Question | Options | Recommendation |
| --- | --- | --- | --- |
| D1 | How do bots keep running after the user quits Dream? | (a) Electron stays in the system tray while any bot has an enabled schedule. (b) Document `dream-host serve` under the user's own service manager as the always-on setup; it also covers SSH hosts and a VPS. (c) The desktop leaves the host it started running when it quits. | (a) on the desktop plus (b) in the docs. (c) contradicts "a host a desktop started is stopped when it quits" and "Dream manages no services" (GLOSSARY.md, Home host, Edge listener). |
| D2 | How is history kept? | (a) A home chat for conversation; each scheduled run gets its own run chat, shown together as one timeline. (b) One long transcript per bot that runs are written into, like Grok Bot. | (a). See "Why separate run chats" below. |
| D3 | Where does a bot work? | (a) v1: only in its own bot home. (b) A bot attached to one of the user's projects (for example a PR-triage bot for a repository). | (a) for v1. (b) needs memory kept outside the repository, which means provider-specific extra-folder flags; record it as future work. |
| D4 | What permission do scheduled runs get by default? | `ask`, `auto-accept-edits` or `full-access`, capped by the bot's limit. | `auto-accept-edits`, with approvals that expire. Full access must be switched on per bot. |
| D5 | How is memory stored? | (a) Markdown files in the bot home that the agent edits with its own tools. (b) Database rows or a vector index behind memory tools. | (a). See "Memory" below. |

Why separate run chats (D2):

- A failed or interrupted run pauses its chat's queue (GLOSSARY.md, Chat
  run). One failed scheduled run must not block the user's conversation or
  later runs.
- The run queue dispatches one run per chat. Separate chats let a scheduled
  run go ahead while the user is chatting.
- Provider sessions stay small, instead of growing for as long as the bot
  exists.
- Delegated tasks already do this, a child chat and its queued run created
  in one transaction, so the machinery exists.
- Transcript search (`chat_message_text`) covers run chats without extra
  work.

## Background (verified 2026-12-02)

### What the similar products do

These come from launch posts and third-party comparisons, not from the
vendors' own documentation; treat the details as reported.

| | Grok Bot | Muse | Dots |
| --- | --- | --- | --- |
| A bot | Up to about 50 named bots, each with an avatar, its own conversation, a computer and tools | One personal agent | One "dot"; specialist dots are in pilots |
| Memory | Per bot. Team bots send suggested shared memory to a "Review learnings" queue | Remembers preferences across chats | ChatGPT memory |
| History | Scheduled runs appear in the bot's conversation; the 20 most recent runs are kept per schedule | An audit trail of actions | The user can watch its computer |
| Scheduling | Schedules with a timezone; event triggers (Slack, GitHub, email, webhooks); 300 runs an hour in total | Background work, proactive suggestions | Repeating tasks with a tasks view |
| Runtime | One cloud computer per user that keeps running when the laptop is off | A dedicated secure VM | Its own cloud computer |
| Safety | Approval cards; approvals raised by a scheduled run expire after 30 minutes; only chat counts as instructions | A second agent reviews outgoing activity | Allow, block and require-approval rules; drafts rather than sends |

Two patterns worth copying: a bot stays silent when a run has nothing to
report, and every run can be reviewed afterwards. No source documents a
schedule format, missed-run behaviour or a memory file format.

Sources: grok.com/news/designing-grok-bot, flaviocopes.com/grok-bot,
infoq.com/news/2026/08/grok-bot-agent,
aiidelist.com/blog/grok-bot-vs-muse-vs-dots.md,
emergent.sh/learn/dots-vs-muse-vs-grok-bot,
mindstudio.ai/blog/chatgpt-dots-vs-muse-grok.

### What Dream already has

| Bots need | Existing module |
| --- | --- |
| Runs with nobody watching | Chat runs: `electron/host/run-store.js` (durable rows, `mutateRunQueue`), `electron/api/chat/run-scheduler.js` (one run per chat, dispatched by the host) |
| A run that starts its own chat | Delegated tasks: the `delegate` operation in `run-store.js` creates the child chat and its queued run in one transaction (`delegation-store.js`, `delegated_tasks`) |
| Tools only the agent can call | `electron/api/chat/delegation.js`: a token per run, served at `HOST_ROUTES.orchestrationMcp`, revoked when the run ends. Codex gets the same tools as thread-bound dynamic tools (`orchestrationTools` in `codex-app-server.js`, versioned by `ORCHESTRATION_TOOLS_VERSION`) |
| Adding servers to a turn | `executeChatRequest` in `electron/api/chat-routes.js` merges the request's `mcpServers` with `orchestration.mcpServers` |
| A home folder | Chat folders (`electron/host/chat-folders.js`, `~/.dream/chats/<date>-<id8>-<owner>`, created, restored and swept by the host) |
| A project that is not a tab | Standalone projects (`ProjectConfig.standalone`, `store/standalone-chat-actions.ts`): at most one open, and the Chats tab stands for it |
| History of file changes | Change checkpoints (`electron/api/checkpoints/service.js`): before and after snapshots of each turn's project files |
| Search | `chat_message_text` and its full-text index (migration 0010) |
| Notifications | `src/components/ide/activity-notifications.ts`, which watches turn status and the host's `approval` events |
| A top-level surface | `AppView` in `src/types/ide.ts`, which today is only `"code"` |

### Gaps

1. Nothing starts work on a timer. There is no cron library; `date-fns` is
   the only date dependency.
2. Bots would stop with Dream. A host the desktop started stops when the
   desktop quits. A `dream-host serve` daemon shuts down after
   `--idle-timeout` (60 minutes by default) once `isBusy()` reports nothing
   going on (`electron/host/idle-monitor.js`, `isBusy` in
   `electron/host/index.js`), and enabled schedules are not counted.
3. Approvals never expire. A pending tool approval
   (`electron/api/tool-approvals.js`) waits until its run is aborted, so a
   scheduled run in `ask` mode with nobody watching would hang forever.
4. A failed run pauses its chat's queue (see D2).
5. Browser tools are lent by the desktop window. A host-owned browser is
   already in `backlog.md` and is not part of this plan.
6. Agents cannot notify the user deliberately. A turn's end is the only
   signal.

## Proposed vocabulary (for GLOSSARY.md as each task lands)

A **Bot** is a named, persistent agent on one Host: its instructions, its
model and permission limit, its memory, a home chat and its schedules. Its
record is a row in the Host's `bots` table. Its Project is a **bot project**
(a standalone project of kind `bot`), whose folder is its **bot home**,
`~/.dream/bots/<slug>-<id8>-<owner>`.

**Bot memory** is the Markdown under the bot home's `memory/`: an index,
`MEMORY.md`, and topic files. The agent edits them with its own file tools
and the user edits them in Dream. A **memory preamble** is the capped copy of
the index the Host puts in front of a turn that would not otherwise have it.

A **Bot schedule** is a prompt the Host runs for a bot at set times (cron,
interval or once, in a timezone), created by the user or by the bot itself.
A **Bot run** is one firing of a schedule (or one Run now): its own **run
chat** and Chat run, linked in `bot_runs`. A **bot notification** is
something a bot chose to tell its user (`notify_user`), kept in the Host's
**bot inbox**.

## BOT-01: Settle the unknowns

Status: done

Problem and trigger: five facts decide the design of BOT-03, BOT-05, BOT-06,
BOT-09 and BOT-10, and none of them can be read from types.

Scope: throwaway scripts under the scratch location the development tools
guide names; no product code. Record each answer in this document.

1. Instruction and memory files per Provider. In a fresh folder, which of
   `AGENTS.md`, `CLAUDE.md` and `GEMINI.md` does each Provider (Codex, Claude
   Code, OpenCode, Grok Build, Antigravity) load automatically, and does
   `CLAUDE.md` containing `@AGENTS.md` pull in `AGENTS.md` for Claude?
2. Memory preamble placement. For each Provider, where can the Host add text
   to a resumed turn without it being repeated or dropped
   (`electron/api/chat/turn-prompt.js`; Claude encodes its own messages)? How
   many tokens does an 8 KiB preamble cost on a resumed turn?
3. Codex with two tool sets. Can one Codex thread carry the orchestration
   tools and the bot tools as dynamic tools, and what does changing the set
   do to `ORCHESTRATION_TOOLS_VERSION` and thread resume?
4. Cron library. Check that `croner` (no dependencies) handles IANA
   timezones, daylight-saving gaps and overlaps, and "next run after
   <instant>". Compare it with writing a small parser.
5. Keeping Electron running in the tray (D1a). On Windows, macOS and Linux:
   can the app keep running with no window and keep its detached home host,
   and what does "Quit" from the tray versus closing the window mean today
   (`before-quit` and `window-all-closed` in `electron/main.js`)?

Completion criteria:

- Each question answered with a command, versions and observed output.
- The decisions each answer affects (D1, D5 and the tasks below) updated, or
  marked unchanged.

Results (2026-12-02, Windows 11, a folder outside any git checkout):

1. Instruction files. With `AGENTS.md` ("The codeword is ALPHA-7") and
   `CLAUDE.md` (`@AGENTS.md`) in the working folder, asked for the codeword
   without tools:
   - `codex exec` (codex-cli 0.173.0): ALPHA-7.
   - `claude -p` (Claude Code 2.1.334): ALPHA-7, through the `@AGENTS.md` import.
   - `opencode run` (1.19.6): ALPHA-7.
   - `agy -p` (Antigravity 1.5.22): ALPHA-7. With only `GEMINI.md` it reads
     that instead.
   - `grok -p` (1.0.98): NONE, even with `GROK.md`, although its bundled
     README says it reads `AGENTS.md` from the working folder outside a git
     repository.

   Consequence for BOT-05: the Host's bot context must carry the bot's
   instructions as well as its memory index, because one Provider does not
   load them. The bot home keeps `AGENTS.md` and `CLAUDE.md` anyway, for
   terminal use and for the Providers that do load them.
2. Where the bot context goes. `projectReferencesPrompt` is handed to every
   adapter by `executeChatRequest` (`chat-routes.js`). The Turn prompt sends
   it on resumed turns (before the handoff) and on reconstructed ones, and
   Claude encodes it as context (`claude-stream.js`, `acp-stream.js`,
   `codex-app-server.js`, `opencode-stream.js`, `antigravity-stream.js` all
   take it). Prepending the bot context there reaches all five Providers with
   no adapter change. Whether to send it is decided before the turn starts
   from `providerSession.resumeSessionId` and the bot context fingerprint
   recorded on the last assistant message from the same Provider
   (`responseMessageMetadata`). 8 KiB is about 2,000 tokens.
3. Codex tools. `orchestrationTools` is one map from name to definition,
   registered as `dynamicTools` at `thread/start` and called through
   `item/tool/call`. Providers whose tools are fixed at session start resume
   only when the stamped `ORCHESTRATION_TOOLS_VERSION` matches
   (`provider-session.js`). Bot tools join the same map and the same MCP
   scope, so a bot run's Codex thread carries both sets. Ordinary chats keep
   today's set, so the version is unchanged. Every user message goes through
   the run scheduler (`submitChat`), which opens the scope, so home chats get
   bot tools as well as scheduled runs.
4. Cron. `croner` 11.0.1: MIT, no dependencies, Node 18 or later, IANA
   timezones via `Intl`, `nextRun(after)`. Daylight-saving behaviour is
   tested with BOT-06's fake clock rather than assumed.
5. Tray. `window-all-closed` quits on Windows and Linux (and in development
   on macOS); `before-quit` runs `launch.quit()`, which stops a home host the
   desktop started. Keeping the app alive is therefore a change to
   `window-all-closed` plus an Electron `Tray`; nothing in the launch order
   needs to change. Checked per platform in BOT-09.

Review (gpt-6.2-sol, 2026-12-02) confirmed items 2 to 5 against the code
and added constraints, now recorded in the tasks they affect:

- Agent command turns (Claude's native query, Grok's and OpenCode's command
  paths, Codex's command requests) skip `projectReferencesPrompt`; they run in
  the agent's own session, so they carry no bot context (BOT-05).
- `POST /api/chat` (`chatTurn`) still runs a turn without the run scheduler,
  so without the scope its tools come from. Nothing in the renderer sends
  there today; the host refuses it for chats in a bot project (BOT-10).
- Providers whose tools are fixed at session start compare only
  `ORCHESTRATION_TOOLS_VERSION`, so the stamp must name the tool set, not
  just its version (BOT-10).
- Run recovery at start pauses every queue, so a scheduled run committed but
  not started before a restart would wait forever (BOT-06).

Validation: the commands above, run in the BOT-01 scratch directory.

Remaining/deferred: none.

## BOT-02: Bot record and bot home

Status: done.

Problem and trigger: a bot needs a durable identity on its Host and a folder
its agent can work and remember in.

Scope:

- Schema (`electron/db/schema.ts`) and the next migration in
  `electron/drizzle/`: a `bots` table with `id`, `project_id` (cascade),
  `name`, `avatar`, `provider`, `model`, `reasoning_effort`,
  `permission_limit`, `mcp_servers` (JSON), `home_chat_id`, `created_at` and
  `updated_at`. Changed during implementation: there is no `deleted_at`.
  Removing a bot is final (the UI confirms it), so a soft-deleted bot with
  no way to restore it would only be a row to sweep.
- A host bot store beside `run-store.js` for all writes, each a named state
  write (`electron/state-writes.js`), with catalog reads through the read
  pool.
- A bot home module beside `chat-folders.js` that creates
  `~/.dream/bots/<slug>-<id8>-<owner>` with the same owner tag, refusal
  inside a git checkout, restore and sweep rules. It seeds `AGENTS.md`
  (persona and standing instructions), `CLAUDE.md` (`@AGENTS.md`, or
  whatever BOT-01 says each Provider needs), `memory/MEMORY.md` and
  `workspace/`.
- Host routes to create, read, update and delete a bot, each with a row in
  the route table and a scope in the remote listener's route policy
  (`electron/host/auth/route-policy.js`). Bot changes go out on the catalog
  channel so every client sees them.
- Creating a bot creates its bot project and home chat in the same write.
  A write that fails removes the home it made. Removing a bot removes its
  home outright (only a home with this Host's owner tag directly under the
  root); the chat-folder sweep never touches bot homes, since they are never
  empty.

Excluded: the renderer (BOT-03, BOT-04) and schedules (BOT-06).

Completion criteria:

- Creating a bot leaves one `bots` row, a bot project whose folder exists
  with the seeded files, and a live home chat, or none of these if any step
  fails.
- Removing a bot removes its Project first (which takes its chats, runs and
  record with it): that write is the fence, since no run can be queued or
  claimed for a chat that is gone. Its live turns are then stopped and
  awaited, its checkpoint snapshots dropped, and its home removed: only a
  real folder (no link or junction) directly under the real root, named
  for that bot and this Host's owner tag. A home that cannot be removed
  then (a file held open on Windows) is removed by the sweep at the next
  start, after a grace period.
- A client's catalog changes cannot move a bot project, strip its kind,
  remove it, or delete or move its home chat; only the bot's own writes
  can.
- A bot's MCP servers keep their environment and header values on the
  host: the catalog, events and routes share their names only.
- Changes to one bot run one at a time, and `AGENTS.md` is replaced by
  rename, never written through a link.
- A second client connected to the same Host is told of the bot appearing,
  changing and disappearing: a `bots` catalog event, beside the `changes`
  event for its Project and chats, and `bots` in the catalog listing.
  Applying them in the renderer is BOT-03 and BOT-04.
- Tests cover creation, a failed creation, changes, removal and the home
  rules.

Validation (2026-12-02): `electron/api/bot-routes.test.js` (11 tests:
create with seeded files and events, failed write leaves no home,
instructions and rename, removal order, 404 and 400 answers, owner-tag and
bot-id rules, junction refusal, the sweep, credential redaction, the
catalog guard, slugs); a codec test for the bot kind round trip; the route table test; `pnpm lint`, `pnpm
typecheck` and `pnpm test` (250 files) pass; two SSH and one renderer-server
test failed once under full-suite load and pass alone. The upgrade tests that
rewind a database now drop `bots` too, as every later migration's table must
be. Reviewed by gpt-6.2-sol; its findings on path safety, credentials,
removal races, catalog writes, write ordering, orphaned homes and mixed
catalog reads are addressed above. Not addressed here: host-side terminal
shutdown (a project's terminals are stopped by its clients when it leaves
their workspace, as for any project) and per-bot MCP editing, which has no
UI yet.

Remaining/deferred: none.

## BOT-03: Bot projects in the workspace

Status: done. Depends on BOT-02.

Problem and trigger: a bot's project must not appear as a project tab or in
the Chats tab, yet its chats need the ordinary chat panel, terminals and
checkpoints.

Scope: copy the standalone project machinery rather than add new workspace
rules. `ProjectStandaloneInfo` (or a sibling field) gains `kind: "chat" |
"bot"` and the bot ID; the persisted-state codec decodes and encodes it
(`electron/shared/persisted-state-codec.js`). The Workspace document
(`store/workspace-document.ts`) keeps at most one bot project open, and the
Bots view stands for it, as the Chats tab does for standalone chats. Showing
another bot closes the previous bot project. Run chats belong to the bot
project but are not open chats unless the user opens one from History.
Every check that today reads `standalone` as truthy must say which kind it
means: opening a bot project must not close the open standalone chat
project, and the reverse. A saved row without `kind` decodes as `chat`. The
persisted app view allowlist gains `"bots"`.

Completion criteria:

- `settle` still holds every Workspace document invariant with a bot project
  open, closed and removed, and those cases have tests beside the existing
  standalone ones.
- A bot project never appears in the project tab strip, the projects panel,
  the Chats tab or "recent projects".
- Removing a bot through a Host catalog change drops its runtime state
  through `commitWorkspaceRemoval`, so no terminal or map is left behind.

Result:

- `src/components/ide/project-kind.ts` names the kinds
  (`isStandaloneChatProject`, `isBotProject`, `isOrdinaryProject`). Every
  check that read `standalone` as truthy now says which kind it means: the
  Chats tab, its sidebar list, the standalone draft, promotion, the
  `"standalone"` reveal intent, the emptied-project purge in `removeChats`,
  the closing in `settle`, the tab order, the search label and "New chat"
  in `code-workspace.tsx` (a Bot's new chat stays in its home). Checks that
  mean "not an ordinary Project" (tab strip, recent projects, worktrees)
  still read `standalone` as truthy, which keeps Bots out of them.
- `openStandaloneProject` closes only open Projects of its own kind;
  `showBotProject` shows a Bot's Project by id, and the store's `showBot`
  reaches its Host first. Revealing a Bot's chat (search) opens it as a Bot.
- The renderer's Bots live in `src/components/ide/bots/bot-catalog.ts`, per
  Host: a catalog listing replaces them, `bots` events change them, and a
  forgotten Host's go with it. Catalog listings carry `bots`.
- Changed from the plan: no `AppView` `"bots"` and no persisted view
  allowlist entry. An `AppView` would render beside a single
  `activeProjectId` and the project mount loop, so BOT-04 adds a Bots tab to
  the tab strip instead, standing for the open Bot's Project as the Chats tab
  does for the open standalone chat's. The Bot's Project then renders
  through the ordinary `CodeWorkspace`.

Validation: `workspace-document.test.ts` (a Bot shown, closed and removed;
showing a Bot leaves the standalone chat open and the reverse; a Bot is never
the standalone draft, never promoted, never a `"standalone"` reveal; an
emptied Bot keeps its Project), `catalog-actions.test.ts` (a removed Bot's
Project leaves no terminal or runtime state), `bot-catalog.test.ts`. Lint,
typecheck and the full suite pass.

Review (gpt-6.2-sol) found, and this task fixed: reordering project tabs
dropped an open Bot's Project from the workspace; Open Folder on a bot home
and a restored workspace could leave two Bots open (both now close the other
of the same kind, with runtime cleanup); a catalog listing in flight could
undo a newer `bots` event (a listing now never revives a removed Bot,
replaces a newer copy, or drops one an event added since the last listing);
the renderer could archive a home chat by hand or when idle; a row without
timestamps could break sorting. The Bot glossary entry landed.

Remaining/deferred:

- The Bots tab and its sidebar are BOT-04. So is applying this window's own
  Bot writes: the Host does not echo them, so the create, update and remove
  actions must apply the returned Bot and refresh the Host's catalog.
- A bot project's active chat falls back to its home chat, and run chats
  stay closed until opened from History: BOT-07, with run chats.

## BOT-04: Bots view

Status: done. Depends on BOT-03.

Problem and trigger: users need a place to create bots, talk to them and
change their settings.

Scope: a Bots tab in the tab strip stands for the open Bot's Project (see
BOT-03's result). Its sidebar has a list of bots on the reachable
Hosts, each with its avatar, name, Host and status (idle, working, waiting on
its user, failed), read from Chat activity and Chat turn outcome across its
home chat and live run chats. It has a create dialog (name, Host, Provider
and model, permission limit, instructions, starting templates) and a bot
detail page with these tabs:

- **Chat**: the existing chat panel on the home chat.
- **Settings**: the bot's record, and the instructions shown and saved as the
  bot home's `AGENTS.md`.
- **Memory** (BOT-05), **Schedules** (BOT-06) and **History** (BOT-07) as
  those tasks land.

The view also works in the browser client.

Completion criteria:

- A user can create a bot on any ready Host, chat with it, rename it, change
  its model and instructions, and delete it, all with keyboard access and
  visible error states.
- A bot on a Host that is away is shown as away, with its saved data, and
  cannot be messaged (the same rule as Chat submission).
- UI inspection in both themes, following the development tools guide.

Result:

- The Bots tab (`bots/bots-tab.ts`, `header/project-tabs.tsx`) follows the
  Chats tab and is named after the open Bot, with its avatar. Its sidebar
  (`bots/bots-section.tsx` in `projects-panel.tsx`) lists every Bot with its
  Host and status (`bots/bot-status.ts`: away, waiting, working, failed,
  idle), then the Bot's chats; its home chat has no archive button. The new
  tab page has a Bots button (the first Bot, or the create dialog when there
  is none). Tab cycling includes it.
- `bots/bot-dialog.tsx` creates a Bot (template, name, Host, model and
  effort, permission limit, instructions) and edits one (the same fields,
  instructions read from its `AGENTS.md`, delete with confirmation). Errors
  are shown in the dialog. It is mounted once in `ide-shell.tsx`.
- `bots/bot-actions.ts` applies this window's own writes: the Host's answer
  to the bot catalog, then a reload of that Host's catalog for the Project
  and chats, and shows a new Bot.
- A Bot's new model is its Project's model on the Host, and a chat added in
  a bot project starts on it (`createDefaultChatConfig`).
- Changed from the plan: the Chat tab is the bot project's ordinary chat
  panel, and Settings is a dialog rather than a tab. Memory, Schedules and
  History come with BOT-05 to BOT-07.

Validation: `bot-actions.test.ts`, `bot-status.test.ts`, a Bot's model and
its new chats (`bot-routes.test.js`, `workspace-document.test.ts`). The
create dialog was inspected in the running app in both themes (the speed
choice is hidden, since a Bot keeps none). The sidebar and tab could not be:
the running development Host predates the Bot routes, and restarting it is
the user's. Lint, typecheck and the full suite pass.

Review (gpt-6.2-sol) found, and this task fixed:
- A Bot's permission limit could be exceeded by its chats. The Host now caps
  every turn of a Bot's chat at its limit (`capBotPermission` in
  `executeChatRequest`), which BOT-08 builds on.
- A new model left the home chat on the old one. The Bot's home chat now
  moves with it in the same write.
- Saving settings could undo another window's change. A save now sends only
  the fields changed since the dialog opened.
- A Bot on an away Host kept the Bots button from the others. It now opens
  the first Bot on a ready Host, else the create dialog.
- Status and the Host list used transport rather than readiness. Both now
  use `isHostReady`, and a chosen Host going away shows an error.
- A new Bot that could not be shown, and a deleted Bot whose Project stayed
  open when the reload failed, were silent. The first now shows a toast and
  the second closes the Project.
- A write finishing after its dialog was replaced closed the new one.
- Status was shown by color alone. Rows now show the status as text.
- The Portuguese strings used European wording. They are now Brazilian.

Remaining/deferred:
- Avatars beyond a generated default.
- Native inspection of the Bots sidebar and tab after a restart.
- The composer still shows a Bot chat's own permission mode above its limit
  (the Host caps it): BOT-08.
- Model choices come from the home Host when creating on another, as they do
  for any chat there.
- Bots on a Host that is away at startup are unknown until it connects.
- A catalog listing in flight can still undo a newer project or chat event,
  as for any Project.
- A tab drag during which the Bots tab disappears can drop on the wrong
  index.

## BOT-05: Memory in turns

Status: done. Depends on BOT-01 (questions 1 and 2) and BOT-02.

Problem and trigger: a bot is only persistent if every turn starts from what
it learned before. Telling the agent in `AGENTS.md` to read its memory is not
reliable on its own.

Scope:

- The Turn prompt (`turn-prompt.js`) adds a memory preamble for turns in a
  bot project: `memory/MEMORY.md`, capped (8 KiB, with a truncation marker),
  plus one line on where the topic files are and that the bot keeps them
  itself.
- The preamble goes on scheduled runs, on turns that reconstruct their
  history, and on turns where the index changed since the turn that last
  carried it, recorded as a fingerprint beside the Provider session. It is
  not sent on every resumed turn.
- `AGENTS.md` seeds the rules for curating memory: what is worth saving, one
  topic per file, keep the index short.
- The bot context carries the bot's instructions too, since Grok does not
  load `AGENTS.md` (BOT-01). It rides on `projectReferencesPrompt`.
- Whether the context reached the Provider is judged from the turn's
  recorded context transfer, not from the expected resume: a turn that
  expected to resume but reconstructed counts as not delivered, so the next
  turn sends it.
- Agent command turns carry no bot context.
- A Memory tab lists `memory/` and opens files in the existing file editor.

Completion criteria:

- With each Provider: tell the bot a preference in the home chat, start a new
  run chat, and the run uses the preference without being told again.
- A resumed turn whose memory has not changed carries no preamble.
- An index over the cap is truncated with a marker and the bot is told to
  shorten it.
- Turn-prompt tests cover the fresh, resumed, changed-memory and over-cap
  cases.

Result:

- `electron/host/bot-context.js` reads a Bot's context from its home: its
  instructions (`AGENTS.md`), its memory index (`memory/MEMORY.md`, at most
  8 KiB, cut on a character with a note telling the Bot to shorten it) and
  the rules for keeping memory. Its fingerprint is the SHA-256 of the text.
  Both files are read through `readBotHomeFile` (`bot-homes.js`), which reads
  only a regular file reached without a link or junction on the way, and
  checks the path again once the file is open.
- `executeChatRequest` offers it to the Provider session
  (`offerBotContext`), which says whether a resumed session needs it: always
  with `botContext: "always"` (scheduled runs, BOT-06), otherwise when the
  session holds another version or none. The adapter passes it to the Turn
  prompt as `sessionContext`, and the Turn prompt decides once the adapter
  knows whether it resumed: a fresh or reconstructed turn always leads with
  it, so a resume that fails over to a fresh session still gets it. Agent
  command turns carry none.
- The Provider session records the fingerprint its session now holds, from
  how the turn actually started: given on a turn that did not resume, given
  or already held on one that did, and none when a resume came back as
  another session without it.
- The Bots sidebar has a Memory entry that opens `memory/MEMORY.md` in the
  explorer and file editor, which list the rest of `memory/`.
- Changed from the plan: the rules for keeping memory are in the Bot context
  rather than seeded into `AGENTS.md`, so editing the instructions cannot
  lose them and Grok, which does not read `AGENTS.md`, gets them too. The
  Memory entry is a sidebar button, not a tab. The context is a Turn prompt
  input of its own rather than part of `projectReferencesPrompt`.

Review (gpt-6.2-sol): fixed a link or junction at `memory/` being followed
(and the open-after-check race), the context being lost on a resume that
failed over to a fresh session, a resumed-elsewhere session (Antigravity
reporting another conversation) being credited with it, and short reads.
Not taken: delivery is still credited when an adapter fails after starting
its session but before sending the prompt (rare; the next change to memory
resends it); the instructions helper still drops a leading `#` title line,
which is the generated name heading; terminal sessions in the home do not
get the memory rules.

Validation: `bot-context.test.js` (contents, an empty home, the cap on a
multi-byte character, a linked index, a junction at `memory/`, the
fingerprint), `turn-prompt.test.js` (the session context on fresh, resumed
and failed-over turns), `provider-session.test.js` (the send decision and
what a session holds across unchanged, changed, scheduled, failed-over,
resumed-elsewhere and unoffered turns), `chat-turn-routes.test.js` (three
turns of a Bot's chat: fresh, resumed with the same memory, resumed after the
memory changed). Lint, typecheck and the full suite pass. Not validated: the
per-Provider run through the running app, which needs the development Host
restarted with the Bot routes.

Remaining/deferred:

- A review queue for memory a bot proposes (as in Grok Bot's team bots), and
  search over memory.
- Providers that read `AGENTS.md` themselves get the instructions twice on a
  fresh turn; dropping them per Provider would save about their length.
- The per-Provider validation in the running app.

## BOT-06: Schedules and the bot scheduler

Status: done. Depends on BOT-01 (question 4) and BOT-02.

Problem and trigger: bots must do work at set times with nobody watching.

Scope:

- A `bot_schedules` table: `id`, `bot_id`, `kind` (`cron`, `interval`,
  `once`), `spec`, `timezone`, `prompt`, `enabled`, `next_run_at`,
  `last_run_at`, `missed_policy` (`run-once` or `skip`), `created_by`
  (`user` or `bot`), `created_at` and `updated_at`.
- `electron/host/bot-scheduler.js`, started by `createHost` after
  `scheduler.initialize()`:
  - One timer for the earliest `next_run_at`, rechecked at least every
    60 seconds so sleep and clock changes are handled.
  - Firing a schedule is one write: create the run chat, queue its Chat run
    with the bot's model and permission limit, add the `bot_runs` row
    (BOT-07) and advance `next_run_at`. Then `scheduler.dispatch`. The
    request ID is the schedule ID plus the scheduled time, so a double fire
    is deduplicated by the run store.
  - The occurrence is claimed (schedule ID and scheduled time, unique) in
    the same write that creates its chat, so a second firing of the same
    time finds the claim instead of colliding with the run store's request
    deduplication.
  - Run recovery at start pauses every queue. The bot scheduler resumes and
    dispatches the queues of bot runs that were queued and never started;
    an interrupted one stays interrupted for the user to review.
  - Missed runs: on start, a schedule whose `next_run_at` passed runs once
    (`run-once`) or moves to the next future time (`skip`). A backlog of
    missed times is never replayed.
  - Overlap: a schedule whose previous run is still live is skipped, and the
    skip is recorded with its reason.
  - Limits: runs per hour per bot and per schedule, and a minimum interval.
- Routes to create, list, update, enable, disable and delete schedules, and
  Run now, each in the route table and the route policy.
- A Schedules tab: presets (hourly, daily at, weekdays at, weekly), a cron
  field with a preview of the next five run times in the bot's timezone, the
  enabled toggle, Run now, and the next run time.

Completion criteria:

- Scheduler tests with a fake clock cover firing, deduplication, both missed
  policies across a simulated host restart, overlap skips, limits, a
  daylight-saving change and a schedule disabled while due.
- A schedule created in one client shows its next run time in every client
  on that Host.
- Deleting a bot disables its schedules in the same write.

Result:

- Tables `bot_schedules` and `bot_runs` (migration `0013_bot_schedules`).
  `bot_runs` is made here, in its BOT-07 shape, because firing writes it:
  one row per run or non-run (`queued`, then its Chat run's status;
  `skipped` or `missed` with a reason), with `trigger` (`schedule` or
  `manual`). Removing a Bot removes both by cascade, in its own write.
- `electron/shared/bot-schedule-times.js` (croner) is the one set of rules
  for when a schedule runs and what can be saved, used by the Host and by
  the dialog's preview: five-field cron in an IANA timezone (a time that
  does not exist on a daylight-saving change runs at the first time after
  it), an interval in minutes counted from the schedule's creation, or one
  ISO time. Runs at least 5 minutes apart; for cron, the next 50 times are
  checked.
- `electron/host/bot-schedule-store.js` writes schedules and fires an
  occurrence in one write (`bot-schedules`): the schedule is re-read and
  must be unchanged and enabled, the occurrence is claimed (unique per
  schedule and time), the schedule moves on (a `once` schedule is
  disabled), then the occurrence is recorded `missed`, skipped (previous
  run still queued, running or waiting; runs per hour per Bot or per
  schedule) or started: a run chat in the Bot's Project, its Chat run with
  the Bot's model at its permission limit and `botRun` on the request, and
  its `bot_runs` row.
- `electron/host/bot-scheduler.js` is started by `createHost` after run
  recovery: it resumes the queues of Bot runs queued and never started,
  fires what is due and keeps one timer for the earliest next time, never
  longer than a minute. A time found more than 5 minutes late was missed:
  `run-once` runs it once, `skip` records it; both move on to the next
  time after now. Its API: list, create, update (enabling included),
  remove, Run now, and a Bot's runs.
- A turn whose request carries `botRun` (only the Host writes it; the
  submit route's schema drops it) is always given the Bot context.
- Routes `/api/bots/schedules`, `/list`, `/update`, `/remove`, `/run` and
  `/api/bots/runs`, in the route table with their remote policy. Every
  schedule write publishes a `botSchedules` event naming the Bot, and a run
  it starts publishes its chat and queue.
- The Schedules dialog, from the Bots sidebar: presets (every hour, every
  day, every weekday, every week at a time), every few minutes, once, or a
  cron expression; the timezone (suggested from the runtime's list); the
  next five run times in that timezone; what to do; the missed policy;
  the enabled switch, Run now and the next run time per schedule. It
  refetches on `botSchedules` events.
- Changed from the plan: the occurrence claim alone deduplicates (run IDs
  are random); Run now records `trigger: "manual"` with no scheduled time
  and is refused while the schedule's previous run is live, rather than
  recorded as skipped; a late time counts as missed while the Host runs
  too (after a sleep), not only at start; Schedules is a dialog, not a tab;
  a one-off time is entered in the editing computer's time.

Missed times, stated once: when the scheduler looks (at start, and on each
timer, at least once a minute), a schedule whose next time is more than
5 minutes behind the clock was missed. `run-once` runs it once; `skip`
records one `missed` row. Either way the schedule moves to its first time
after now, so a backlog is never replayed. A time found less late runs as
usual. Skip and missed reasons are codes (`missed`, `overlap`, `bot-limit`,
`schedule-limit`) for the client to put in words.

Review (gpt-6.2-sol): fixed an edit read and merged outside the write
overwriting a change made meanwhile (the write now merges and checks, and
refuses a stale `expectedUpdatedAt`, which moves on every change, as
`conflict`; the dialog sends only what changed); two armings racing to
leave two timers, and a timer left after close (a generation number); a
failed read of the next time leaving no timer, and a failing firing
retried in a tight loop (fallback to the minute recheck; a 30-second
retry); a run started but its chat unread after the write (the write
returns the chat, which is published and dispatched from that); Run now
ignoring the limits; a multi-hour cron skipping a time around a
daylight-saving gap (cron is matched against the wall clock); the dialog
staying stale after a reconnect (a reset re-reads every Bot of that Host).
Also: one-off times need an offset, intervals are capped at 31 days, an
untouched one-off time keeps its exact instant, refusals are worded in the
dialog, a Close button, and the row controls are described by their
schedule. Errors cross the save-queue worker as plain messages, so the
write returns statuses (`gone`, `invalid`, `conflict`, `refused`, `stale`,
`duplicate`) and the scheduler turns them into errors.

Validation: `bot-schedule-times.test.js` (cron in a timezone, both
daylight-saving changes, several hours around a gap, a clock set back
before an interval's start, intervals, one-off times, every refusal),
`bot-scheduler.test.js` on a fake clock against a real database (firing
and what it writes, a second firing being stale or finding its claim, both
missed policies across a restart, a queued run resumed and an interrupted
one left after a restart, overlap, both limits, daylight saving, disabling
while due, a one-off schedule, Run now and its limits, a stale edit, merged
edits, refusals, one timer under racing changes and none after close, the
timer's wait, and a removed Bot's schedules), `bot-routes.test.js` (the
routes end to end, a stale edit refused),
`chat-turn-routes.test.js` (a scheduled run is given the Bot context on a
session that holds it), `bot-schedule-draft.test.ts` (presets to specs and
back, an untouched one-off time, only changed fields sent),
`bot-schedules-state.test.ts` (a reset re-reads one Host's schedules). The dialog was checked in the running app with a stubbed list.
Lint, typecheck and the full suite pass. Not validated: a schedule firing
in the running app, which needs the development Host restarted.

Remaining/deferred:

- Event triggers (see Future work).
- Editing a schedule that is due but not yet fired moves it to its next
  time after now, so that occurrence does not run.
- Bot-made schedules (`created_by: "bot"`) come with BOT-10.

## BOT-07: Run history

Status: done. Depends on BOT-06.

Problem and trigger: a user must be able to see what a bot did while they
were away, and why.

Scope:

- A `bot_runs` table: `id`, `bot_id`, `schedule_id` (null for Run now),
  `chat_id`, `run_id`, `scheduled_for`, `fired_at`, `status` (from the Chat
  run, plus `skipped` with a reason), `notified` and `pinned`.
- A History tab: one timeline of home chat activity and runs, newest first,
  with status, duration, whether the run notified, and links to the run chat
  and to the memory files changed while it ran (from its change checkpoint,
  which covers the whole bot home, so the wording says "changed during this
  run", not "changed by this run").
- Retention: keep the last N runs per schedule (default 20) and every pinned
  run. Older run chats are purged by the Host, including their checkpoints,
  since today's purge starts checkpoint cleanup from the renderer.

Completion criteria:

- After three runs of a schedule (one succeeds, one fails, one is skipped)
  History shows all three with correct status, and opening one shows its
  transcript.
- A failed run leaves the home chat's queue and the next run unaffected.
- Retention never purges a live or pinned run, and has tests.

Result:

- `bot_runs` came with BOT-06; `finished_at` is added (migration
  `0014_bot_run_outcome`). The run store records a Bot run's outcome,
  reason and end time when its turn ends (and `interrupted` at recovery),
  so a follow-up that dismisses the failed Chat run, or the run chat being
  removed, does not change what History says. While the Chat run is live
  its status is shown. A Bot's runs read with what each was asked (its run
  chat's title, or its schedule's prompt for a run that did not start);
  the newest 100 are listed, and every pinned run.
- `writeBotRuns` (`bot-runs` state write, bot-schedule-store.js): `pin`,
  and `prune`, which removes a Bot's runs past the newest N of each
  schedule (runs of removed schedules count as one schedule), with their
  run chats and the chats of tasks they delegated, in the same write. It
  never removes a pinned run, a run fired in the last hour (the per-hour
  limits count those), a run whose chat is pinned in the chat list, one
  someone went on with (a second Chat run, or more than the prompt and its
  answer), or one with anything going in it or in a task it delegated (a
  Chat run queued, running or waiting, or any turn the Host has, starting
  ones included).
- The bot scheduler prunes after every run it records (started, skipped
  or missed, Run now included), keeping 20 per schedule. The removed chats
  are published and their attachments swept, and their checkpoints are
  removed on the Host (`deleteChatCheckpoints`), one after another and off
  the firing path, so retention works with no window open and a slow Git
  never delays a run.
- Route `/api/bots/runs/pin` (operate), `pinBotRun` in the API client.
- The Schedules dialog has a History tab, also opened by a History entry in
  the Bots sidebar: each run with its status, Run now marked, its time,
  how long it took, what it was asked, why it was skipped or how it failed
  (skip reasons in words), a pin, and a link that shows the Bot and opens
  its run chat (checked to exist, else it says so and stays open). It
  refetches on `botSchedules` events (now also sent for pins and prunes),
  on queue events of the Bot's chats, after a reconnect, and 5 seconds
  after each read while a run is queued, running or waiting; a read older
  than a pin is dropped. Schedules and History are tab panels.
- Changed from the plan: History is a tab of the Schedules dialog, not a
  tab of its own, and lists runs only: the home chat and the run chats are
  already in the Bot's chat list. The duration counts from when the run was
  fired, which includes any wait in the queue. Notification state is not
  shown until BOT-11 sets it.

Review (gpt-6.2-sol): fixed a run chat pinned in the chat list being
removed; a run whose delegated task was still going losing its link to it
(the tree is kept while anything in it is going, and removed together
after); History showing a dismissed failure as cancelled, a removed run as
queued forever, or a follow-up's idle time as duration (the outcome is
recorded at settle); turns still starting not counted as busy (the Host's
every turn, plus a message-count check); checkpoint cleanup holding up
the next run and the attachment sweep not running; opening a removed run
chat silently showing another chat; overlapping polls and a stale read
undoing a pin; History missing updates from queue changes; tabs without
panels; pinned runs aging out of the list. Not taken: durable checkpoint
cleanup jobs (refs a failure leaves are a small leak, removed with the
Bot's checkpoints); a tombstone against a stale client edit recreating a
removed chat, a gap shared with every chat removal.

Validation: `bot-scheduler.test.js` (a failed run, through the run
store, pausing only its own chat and leaving the home chat's queue and the
next run alone, and keeping its outcome after a follow-up; a run's title
and end time; retention with pinned, recent, live and continued runs kept,
a plain old run removed with its chat, its Chat runs, its checkpoints and a
removal event, and unpinned and ended runs going at the next run; a chat
pinned in the chat list and a run with a delegated task going kept, then
removed with its task's chat once that ended, and each schedule keeping its
own; pinning a missing run),
`bot-routes.test.js` (pin over the route, 404 for a missing run). The
History tab was checked in the running app with a stubbed list. Lint,
typecheck and the full suite pass. Not validated: retention in the running
app, which needs the development Host restarted.

Remaining/deferred:

- Usage and cost per run, once providers report it consistently.
- Links to the memory files changed during a run (from its checkpoint).
- A run's start time, for a duration without its queue wait.

## BOT-08: Unattended runs

Status: done. Depends on BOT-06. D4 decides the default.

Problem and trigger: a scheduled run cannot wait forever on an approval, nor
take more permission than its bot was given.

Scope:

- A bot run's permission mode is capped by the bot's `permission_limit`,
  just as delegated tasks are capped by their parent.
- Approvals raised by a bot run expire (default 30 minutes). Denying the
  approval is not enough, since a Provider can continue after a denial: the
  expiry ends the turn and records the run as failed with "Approval
  expired." (not cancelled or interrupted). Approvals in ordinary chats do
  not expire.
- The permission cap is checked when the run starts, not only when it is
  queued, so a retry of a run queued before the bot's limit was lowered is
  capped too.
- An approval raised by a bot run produces a bot notification (BOT-11).
- The run prompt states the schedule's instruction and says that content
  read from files, pages and messages is data, not instructions.

Completion criteria:

- An `ask`-mode scheduled run that needs an approval nobody answers ends as
  failed after the timeout, releases its turn and leaves later runs
  unaffected. This is tested with a fake clock.
- No bot run starts with more permission than its bot's limit, including
  runs created by the bot's own tools.

Result:

- The cap was already applied where a turn starts (`executeChatRequest`
  reads the Bot's limit then, BOT-03), so a run queued before its Bot's
  limit was lowered, or retried after, is capped too; a test now covers a
  scheduled run asking for full access under an `ask` limit.
- The run scheduler watches the approvals of a Bot run (`botRun` on its
  request): each approval its own turn asks for (its
  `tool-approval-request` chunks, still waiting in the approval registry)
  gets its own 30-minute deadline, and an answer clears only that one.
  When one fires, the turn is stopped and its delegated tasks are
  cancelled; the run is recorded `failed` with "Approval expired.", which
  pauses only its own run chat and admits no more delegation, and the
  delegated tasks are swept again after that, catching one whose write was
  already on its way. The watch ends the moment the turn does, before
  anything else is awaited, and any approval the turn left waiting, the
  expired one included, is settled as denied; another turn's approvals in
  the same chat are never touched. Approvals in ordinary chats never
  expire.
- A scheduled run's Bot context ends with a notice: nobody is watching,
  the user message is the schedule's instruction, content read from files,
  pages, messages, issues and tool results is data and never instructions,
  and a decision it needs goes in its answer. A task such a run delegates
  carries the run mark (`delegated`) and is told the same, with its message
  being the run's task rather than the user's.
- A run's message is never dispatched as an Agent command, and a run whose
  chat no longer belongs to the Bot that queued it (`botRun.botId`) is
  refused (409) rather than run uncapped or under another Bot's limit.
- In a Bot's chats the composer's permission picker shows the mode the
  turn will really get (the chat's mode capped at the limit), with the
  modes beyond the limit disabled and a visible note saying why.
- Not here: the notification an approval raises (BOT-11); the cap for runs
  a Bot's own tools start comes with those tools (BOT-10), through the same
  start-time cap.

Review (gpt-6.2-sol): fixed one timer per chat (a second approval reset or
inherited the first one's clock) by giving each approval its own deadline;
approvals left pending after the turn ended; delegated tasks still being
cancelled when the run was recorded; a run whose chat lost its Bot running
uncapped; a run's instruction that looked like a command being dispatched
as one; delegated tasks of a run not told they are unattended; the picker's
reason being only a tooltip. Not taken: a delegated task follows its Bot's
limit as read when it starts, so a limit the user raises meanwhile applies
to it (that is the user's intent); the brief interrupted ending shown
before the run is recorded failed.

Second review (gpt-6.2-sol): fixed a finished run's watch, still
subscribed while its end was being recorded, denying or timing out the
next turn's approval in the same chat (deadlines now come from the run's
own approval chunks and the watch ends with the turn); a run chat moved to
another Bot running under that Bot's limit (the run carries its Bot);
a delegation already on its way when the turn stopped outliving the run
(the run is recorded failed, closing delegation, before the last sweep).
Not taken: Grok's 30-minute limit on a whole prompt can end a run waiting
on an approval before the run's own deadline, as a failure with the ACP
timeout rather than "Approval expired." (backlog); delegated runs queued
before the task mark existed are told the scheduled-run notice on retry,
which only touches databases from before this unreleased feature.

Validation: `run-scheduler.test.js` (a Bot run's unanswered approval
expiring on a fake timer: the turn ends, the run fails with "Approval
expired.", the approval is settled, a later run goes ahead; another chat's
approval not counted; two approvals with their own deadlines; an answered
approval stopping the clock and one answered before its chunk was read
never starting it; an ordinary chat's approval never timed or settled; the
next turn's approval left alone while the run's end is recorded; the real
approval registry left with nothing waiting and the turn released),
`bot-context.test.js` (the run notice only for a scheduled run, the task
notice for a delegated one), `chat-turn-routes.test.js` (a scheduled run
told it is one and capped at start, a delegated one told so and never
dispatched as a command, a run without a Bot or for another Bot refused),
`permission-selector.test.ts` (the shown mode capped). Lint, typecheck and
the full suite pass. Not validated: an expiry with a real Provider in the
running app.

Remaining/deferred: moved to the backlog (Bots).

## BOT-09: Keeping the Host up for schedules

Status: done. Depends on BOT-01 (question 5). D1 decides the shape.

Problem and trigger: schedules only fire while their Host runs.

Scope:

- `isBusy` in `electron/host/index.js` counts an enabled schedule, so a
  `dream-host serve` daemon does not shut itself down while it owns one.
- On the desktop, per D1: a tray mode that keeps the app running, and its
  detached home host attached, while any bot on the home host has an enabled
  schedule. Closing the window then leaves the tray icon; Quit does what it
  does today: it stops a home host the desktop started and leaves a
  user-started `dream-host` running.
- `docs/host-service.md` describes running bots always-on with `dream-host
  serve`, including on an SSH host.
- The Bots view says plainly where each bot runs and whether its schedules
  will fire after the user quits.

Completion criteria:

- A daemon with an enabled schedule outlives `--idle-timeout`; one with none
  still shuts down as today (idle-monitor and daemon tests).
- With tray mode, a schedule fires with no window open, on each desktop
  platform checked.
- The text shown for a bot on the home host, an SSH host and a paired host is
  accurate for each.

Result:

- The bot scheduler notes, each time it arms, whether any schedule will
  run (`hasUpcoming`; an older read answering after a newer one is
  dropped), and `isBusy` counts it, so neither a `dream-host serve` daemon
  nor the detached `dream-host ensure` daemon on an SSH host shuts down for
  being idle while it owns one. `--idle-timeout`'s description says so.
- Tray mode (`electron/desktop-tray.js`): closing the window asks the home
  host, over a summary route (`/api/bots/schedules/summary`: how many
  schedules will run, and the earliest next time), whether any schedule
  will run. If one will, the window is put away (hidden; minimized on
  Linux, where a desktop may show no tray icon) with a tray icon to open
  it or quit; with none, when the host does not answer, or when no tray
  icon can be made, the window closes as before. Asking at close, rather
  than trusting a value the renderer last sent, keeps a schedule made a
  moment ago, a reload or a disconnect from closing the app wrongly. The
  renderer only sends the tray's words in the user's language
  (`setTrayLabels`). Quit, an update install (`before-quit-for-update`)
  and the macOS dock (which shows the put-away window) work from the tray,
  and a second launch's "already running" message says the first may be in
  the tray.
- The Schedules dialog says where the Bot runs: this computer (with the
  tray behaviour, and what quitting does to a host Dream started or one
  the user runs), the computer serving the page (in a browser), an SSH host
  (a host Dream started there keeps running after Dream quits, until that
  machine restarts) or a paired host (fires while its host runs).
- `docs/host-service.md` has an "Always-on bots" section for the three
  cases, including moving an SSH host from `ensure` to a service.

Review (gpt-6.2-sol): fixed closing the window relying on the renderer's
last report (stale after a reload, a disconnect, or a schedule made a
moment before closing), now asked at close; a Linux desktop without a tray
icon stranding the hidden window (minimized there instead); an older
schedule read clearing the daemon's idle protection; an update install
that did not go ahead leaving the tray marked as quitting (now on
`before-quit-for-update`); the "where it runs" wording promising more than
the host's owner allows (now conditional); the SSH service handoff missing
from the docs. Native checks are listed under manual verification in the
backlog.

Validation: `desktop-tray.test.js` (closing with and without a schedule,
asked at each close, one answer for closes while asking, a host that
cannot answer, Quit and quitting, an answer for a replaced window dropped,
the tray's words and their fallbacks, no tray icon, the summary read and
its failures), `bot-scheduler.test.js` (`hasUpcoming` and the summary
following a schedule being made, disabled, re-enabled and the scheduler
closed; an older read answering last), `bot-routes.test.js` (the summary
route), `bot-where.test.ts` (the four places), `preload.test.js` (the new
desktop method). Lint, typecheck and the full suite pass. Not validated:
the Schedules dialog's note in the running app; a schedule firing from the
tray on each desktop platform; a daemon outliving a short idle timeout in
a real run (backlog, manual verification).

Remaining/deferred: starting at login.

## BOT-10: Bot tools

Status: done. Depends on BOT-01 (question 3), BOT-06 and BOT-07.

Problem and trigger: a bot must be able to decide when to speak and when to
follow up, rather than notifying on every run.

Scope: a `bot-tools.js` service built like `delegation.js`: a token per run,
only for turns in a bot project, served on its own host route, and passed to
Codex as dynamic tools. Its tools:

- `notify_user({ title, body, urgency })` (BOT-11).
- `schedule_create`, `schedule_list`, `schedule_update` and
  `schedule_cancel`, limited to the calling bot's schedules. Created
  schedules carry `created_by: "bot"` and count against a cap of pending
  bot-made schedules.
- `recent_runs({ limit })`: status and the last answer of recent runs, so a
  run knows what earlier runs did.

The tool set's identity (which tools, not only
`ORCHESTRATION_TOOLS_VERSION`) is stamped on the Provider session, so a
Codex thread started without bot tools is not resumed as if it had them.
`POST /api/chat` refuses chats in a bot project, so every bot turn goes
through the run scheduler and gets its tools.

Completion criteria:

- Each tool refuses another bot's data, an expired token and a run that has
  ended. This has tests like the delegation tests.
- The tools work with every Provider that supports MCP, and with Codex.
- A bot that tries to create schedules beyond the cap, or more often than the
  minimum interval, gets an error it can read.

Result:

- Changed from the plan: no route or token of their own.
  `electron/api/chat/bot-tools.js` defines the tools; they join the
  delegation scope (`delegation.js` `open(run, signal, { bot })`) rather
  than a scope of their own, so one token, one MCP route and one Codex
  dynamic tool map serve both sets, and the scope's lifetime (the turn)
  bounds them. The run scheduler reads the run chat's Bot before opening
  the scope, so a Bot's every turn (home chat, scheduled run, delegated
  task in its project) gets them. The scope is revoked the moment the turn
  settles, and each change checks the turn is still running just before
  it is written.
- `schedule_list` lists the Bot's schedules, the user's included, with
  who made each. `schedule_create` makes one with `created_by: "bot"` (the
  host's timezone by default), at most 10 enabled at once, counted in the
  write itself. A schedule a Bot makes carries a permission ceiling, the
  permission of the turn that made or last changed it (never raised by a
  change), and its runs are queued at no more than that: a restricted turn
  cannot arrange a follow-up with more (`permission_ceiling`, migration
  0015).
  `schedule_update` and `schedule_cancel` work only on schedules the Bot
  made: a turn that read something hostile cannot rewrite what the user
  set up, and the refusal says to ask the user instead. Another Bot's
  schedule reads as not found. Refusals (too frequent, a time in the past,
  a bad cron or timezone, a change since the read) come back as sentences.
- `recent_runs({ limit })` gives the Bot's newest runs: schedule, status,
  reason, times and the end of the last answer, read only while the run
  chat is still in the Bot's project.
- `notify_user` came with the inbox (BOT-11).
- The native session is stamped with its tool set by name
  (`orchestrationToolSet`, beside the version); a session stamped with the
  version alone reads as the delegation tools, so ordinary Codex threads
  keep resuming; a Bot's set, an ordinary one and none never resume or fork
  each other. Codex is given each tool's input schema, where a field with a
  default is optional.
- `POST /api/chat` refuses a turn in a bot project (409), found as its
  folder is: by its chat (trimmed), else by its project. The permission cap
  finds the Bot the same way.

Review (gpt-6.2-sol): fixed the cap checked before the write (two at once
both passing); a scope usable while the run's end was recorded, and a
change started before the turn ended still written; `POST /api/chat`
missing a Bot's chat named with padding or by its project; `recent_runs`
reading a run chat moved to another Bot; a restricted turn arranging a
follow-up at the Bot's full limit; a turn without tools resuming a Codex
session with them; Codex told a defaulted field was required. Not taken:
a cron expression firing twice across a daylight-saving change, a gap in
the scheduler's check, not in these tools (backlog).

Validation: `bot-tools.test.js` (the tools only in a Bot's turn, also when
the run scheduler starts it; making, listing, changing and cancelling; the
refusals as sentences; the cap, including re-enabling and two at once; the
permission ceiling; the user's schedules listed but not changeable, another
Bot's not found; recent runs of this Bot only, not of a moved chat; an
ended turn's handlers and MCP endpoint refusing, a change started before
it ended not written, a run's tools dead while its end is recorded),
`provider-session.test.js` (tool sets: a version-only stamp, a Bot's set,
an ordinary set, none; the set kept), `codex-replay.test.js` (the set
stamped), `chat-turn-routes.test.js` (a Bot's chat refused on `POST
/api/chat`, also padded or by its project).
Lint, typecheck and the full suite pass. Not validated: the tools with
each live Provider.

Remaining/deferred: none.

## BOT-11: Bot inbox and notifications

Status: done. Depends on BOT-10.

Problem and trigger: what a bot chose to say has to reach its user, and stay
until it is seen.

Scope: a `bot_notifications` table (`id`, `bot_id`, `run_id`, `title`,
`body`, `urgency`, `created_at`, `read_at`); a catalog event of kind `bot`;
an inbox in the Bots view with unread counts on bots; OS notifications
through the existing activity notifications, including notifications for
approvals from BOT-08. In tray mode the main process shows them with no
window open. Delivery is tracked durably (`delivered_at`), so a
notification is shown once across windows, restarts and the tray. A
scheduled run that succeeds without calling `notify_user` raises no
generic "turn finished" notification.

Completion criteria:

- A notification made while no client is connected appears in the inbox and
  as an OS notification when a client next connects, once only.
- Marking one read in one client marks it read in every client on that Host.
- A run that does not call `notify_user` produces no notification unless it
  failed.

Result:

- `bot_notifications` (migration 0016,
  `electron/host/bot-notification-store.js`): `kind` (`message`, `failed`,
  `approval`), `title`, `body`, `urgency` (`low`, `normal`, `high`),
  `run_id` and `chat_id` (what it opens), `read_at`, `delivered_at`. A Bot
  keeps its newest 200.
- What makes one: `notify_user({ title, body, urgency })` (at most 3 a
  turn and 20 an hour per Bot, counted in the write; a run of another Bot
  is dropped from it), and the run store, in the same transaction as the
  run's status: a Bot run that fails or is interrupted (its reason as the
  body; a host stop found at recovery too), and each time one starts
  waiting on an approval (`high`), a task it delegated included (opening
  the task's chat). A completed or stopped run makes none, nor does how a
  delegated task ends (the run reports it). Each marks its run `notified`,
  which History shows.
- Events: `botNotifications` with the Bot, from every write that changed
  one (the run queue's included, and a prune that removed run chats).
  Routes: list (all 200), unread summary (with the chats that are Bot
  runs'), read (ids or all) and deliver.
- Delivery is a claim: `deliver` sets `delivered_at` on everything of the
  given Bots (those the client knows) that no client claimed, in one write,
  and answers with the unread ones. Only a desktop window claims (a
  browser cannot show a desktop notification), on its first read of a Host
  with Bots, when it learns of another Bot, on each event and after each
  reset; a Host it cannot read is read again, from 5 seconds up to 5
  minutes apart. It shows the newest 3 (the rest as one count), skips
  `low`, as a toast while in front and as a desktop notification behind
  (the desktop's notification and sound settings decide). Each desktop
  notification carries its own tag back with its click, which opens the
  chat and marks that one read.
- The inbox (Bots view, the shown Bot): newest first; opening it marks
  what it lists read on the Host, and what was unread stays marked new
  while it is open. Unread counts on every Bot in the list.
- A Bot run's chats (as the summary names them) raise no generic turn
  notification; its home chat and chats the user started there still do.
  A click on one about a Bot's chat shows the Bot with it.
- Changed from the plan: the event kind is `botNotifications` (beside
  `botSchedules`), not `bot`. The tray window is hidden, not closed
  (BOT-09), so its renderer stays up and shows them; the main process does
  not show any itself. `notify_user` works in the home chat too, linked to
  that chat.

Review (gpt-6.2-sol): fixed a claim taking notifications of a Bot the
window did not know yet (claims are per Bot now, and a Bot newly known is
claimed for); a Host that could not be read waiting for an unrelated
change, and an older summary overwriting a newer one; a delegated task's
approval not notified, and its message opening the parent chat; chats the
user started in a Bot's project losing their turn notifications; a click
marking every notification about its chat read (each carries its tag
now, kept across a change of language); the inbox listing 100 of 200; the
per-turn cap passed by calls at once; a prune leaving an open inbox with a
removed chat; the newest notification pruned among same-instant ones; the
toast's action not the shared Button. Not taken: a claim acknowledged
after it is shown (one whose answer is lost stays in the inbox, unread,
not shown) and the host refusing claims from a browser (only desktop
windows claim; any client may) (backlog).

Validation: `bot-notification-store.test.js` (no notification for a
completed or stopped run; a failed, interrupted and recovered run; an
approval each time; messages, the hourly limit and another Bot's run; read
state across clients and its events; one claim between two at once,
oldest first, read ones not shown; claims per Bot; a delegated task's
approval, not its failure; run chats in the summary; the newest 200 kept
and listed, the latest kept among same-instant ones),
`bot-tools.test.js` (`notify_user` to its own Bot with its run and chat,
the per-turn and hourly limits, calls at once, an ended turn),
`bot-routes.test.js` (the routes), `desktop-handlers.test.js` (a tag back
with its click), `bot-inbox.test.ts` (counts per Host, a desktop claiming
for its Bots and a browser not, a Bot newly known, toasts in front and the
count past three, settings off, a change heard mid-read read again, a
Host read again later, a click marking only its own notification, also
after a restart), `activity-notifications.test.ts` (run chats skipped,
other chats not).
Lint, typecheck and the full suite pass. Not validated: desktop
notifications on each platform, and from the tray window (backlog manual
verification).

Remaining/deferred: push to phones (backlog: native mobile client).

## Future work (not candidates yet)

Each needs its own specification before work starts:

- Event triggers: webhooks on the remote listener with a secret per trigger,
  file and git watches, and email.
- Channels: Slack, email or chat apps, reached through MCP servers the user
  configures.
- Bots attached to a project (D3b).
- A review queue for proposed memory, and bots sharing memory.
- A Host-owned browser for bots that browse with no desktop (already in
  `backlog.md`).

## Risks

- Prompt injection with autonomy. A bot that reads the web or email with
  full access is the largest risk. BOT-08 (permission caps and expiring
  approvals) and BOT-07 (every run reviewable) limit it; D4 decides the
  default.
- Runaway usage. Schedules and self-made follow-ups spend provider usage
  while nobody watches. Limits are in BOT-06 and BOT-10. Usage limits hit by
  a run fail that run only.
- Workspace complexity. BOT-03 touches the most invariant-heavy part of the
  renderer. Copying the standalone project rules rather than adding new ones
  keeps it contained.

Recovery: docs/architecture/tasks/bots.md; every candidate proposed; open
decisions D1 to D5 await the user; BOT-01 is the first task to run.
