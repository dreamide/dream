# Glossary

Canonical names for the concepts in Dream's code. When a file uses a
different word for one of these, the word here is the one to move toward.

## Project

A directory the user has opened in Dream, with its own chats, UI layout and
model selection. `ProjectConfig` in `src/types/ide.ts`. A project is **open**
(in the tab strip) or **closed** (kept in the closed list so it can be
reopened with its chats intact).

## View switcher

The header control that shows the **Chats view**, the **Bots view** or the
**Code view** (`header/view-switcher.tsx`), as icons in the header after the
back and forward arrows. The view on screen is not
saved on its own: it follows the active Project's kind (`shellViewOf` in
`project-kind.ts`), and with no active Project the new-project page belongs
to the Code view. Switching shows where the user left off in that view
(the shown standalone chat, the shown Bot, or the ordinary Project used last,
`lastUsedOrdinaryProject`) and closes nothing. Each view carries one status
dot for its Projects' chats, most urgent first: waiting on the user, finished
unseen, still running (`summarizeActivity`). The Code view is the one
with the tab strip, whose tabs are only ordinary Projects; next and previous
project cycle those tabs.

A **Project directory** is identified by its Host and normalized path. Two
Hosts can have Projects at the same path, each with its own Chats and place
in the open or closed list.

An **editor destination** is an editor or file manager that can open a
Project directory from this desktop. Remote Projects need a saved SSH target
and an editor that supports remote opening.

An **open-project attempt** is one request from the open-folder dialog to
open a typed or selected directory on a chosen Host. Dismissing the dialog,
changing the Host or path, or starting another attempt retires the old one;
late results from it cannot open a Project.

## Project file traversal

The recursive selection of a Project's regular files for file-name lookup,
Composer mentions and text search. It skips blocked directories, symlinks and
paths excluded by any applicable `.gitignore` on the way down. Selecting a
subdirectory keeps ancestor ignore rules and paths relative to the Project.
The directory browser has a different purpose: it shows immediate entries,
including ignored files and symlinks. Text search further filters the selected
files by content, size and the user's query options.

## Project file tree

The Files panel's tree of a Project's files
(`src/components/ide/project-file-tree.ts`): one `@pierre/trees` model, its
directories listed as they are expanded and never while the tree's filter
is open. Typing a filter injects matching paths from a cached flat index
instead of walking folders. Revealing a file loads and expands its
ancestors; a file absent once the root has loaded is **missing** (its tab
closes), one overtaken by a refresh is **superseded**. The directory
loader and path index are its internals. Not the directory browser, and
not Project file traversal (which is the host's side of the file list).

## Project search work budget

The maximum number of individual matches a Project text search retains across
all files and lines. A dense line can use the remaining budget without retaining
every match on that line. Finding one additional match makes the result
**truncated**; reaching the limit alone does not prove more matches exist.
Cancelled searches return only the matches collected before stopping.

## Worktree

A project that is a git worktree of another project's repository.
`ProjectConfig.worktree` (`ProjectWorktreeInfo`) is non-null; the parent
project is `parentProjectId`. Its lifecycle is one module on each side of
the route seam. The main process's **worktree lifecycle**
(`packages/host/src/api/project-git/worktree-lifecycle.js`) lists, creates,
compares, merges and forgets worktrees over the one git runner. The store's
**worktree actions** (`src/components/ide/store/worktree-actions.ts`)
create, attach, complete, forget and purge worktree projects. The
**worktree record** is the Host's: it makes the checkout and its Project
with the record in one Hub API Operation (`worktrees.create`), and records a
folder git lists as a linked worktree when a Project is created at it
(`projects.create`), keeping a record made at creation (`packages/host/src/host/hub.js`).
To **forget** a worktree is to remove its
checkout, its branch once merged, and what Dream kept for the directory
(checkpoints); to **purge** it is to drop the app's own record of it, chats
included. A worktree git has already forgotten is answered as gone (404),
never by matching the error text.

**Finishing a worktree** (`src/components/ide/git-actions/worktree-finish.ts`)
is merging its branch into its base, removing it, or both. A worktree
project's Git actions dialog and the projects panel's remove dialog render
the same flow. It decides when a worktree may be removed (its status read,
uncommitted changes only when discarded, its branch only after an unblocked
delete preview) and when it may merge. It purges a worktree only after git
has removed it. The dialogs differ only in when they purge: on closing, or at
once.

## Project kind

What a Project is for: its `standalone.kind`, an open string of lower-case
dotted segments (`packages/protocol/src/project-kinds.js`). A Project with no
`standalone` record is a folder the user picked; a client names those
`folder`. `chat` (Standalone chat) and `bot` (Bot) are the kinds the Host
has rules for; any other kind, such as `example.notes`, is a client's, and
the Host stores it without interpreting it. A kind is fixed when the
Project is made: the Host ignores a catalog change that would give it
another, except a standalone chat converted into a Project.
A client names the kinds it shows when it lists the catalog and opens the
host socket, and is sent only those Projects, their chats and the events
about them (**catalog view**, `packages/host/src/host/catalog-view.js`). A client
that names none gets `chat`, `bot` and `folder`, which Dream names too.
The **catalog index** (`packages/host/src/host/catalog-view.js`) keeps each
Project's kind, creator token and each chat's Project in the host's memory, so
an event is filtered by what its ids were when it happened, a removed Project
included. It is created by the Host and shared by the state bus
(`packages/host/src/host/state-bus.js`) and the host socket's catalog channel
for event filtering, rather than owned by the socket.

**App data** is JSON a client keeps on a Project or Chat (`metadata.app`)
under its own key. The Host stores and returns each entry untouched, writes
it a key at a time (a key a writer omits stays, `null` removes it) and
refuses a write that would grow it past 64 KiB. A catalog write keeps every
`metadata` key the writer does not send, so a client never erases what it
does not know (`mergeMetadata`, `packages/host/src/host/catalog-store.js`). Dream's
own views keep no App data.

## Managed folder

A Project folder the Host makes and removes with the Project
(`packages/host/src/host/managed-folders.js`): a Standalone chat's chat folder
(`~/.dream/chats/<date>-<id8>-<owner>`), a Bot's bot home
(`~/.dream/bots/<slug>-<id8>-<owner>`), and the folder of a Project of a
client's kind (`~/.dream/projects/<kind>/<slug>-<id8>-<owner>`), optionally
seeded with files (`POST /api/project-folders`). One lifecycle module owns
creation, verification (`realpath` + owner tag), removal, sweeping, chat
restore, and chat-to-Project conversion with a single `ManagedFolderError`;
`bot-homes.js` keeps only link-safe Bot file and `AGENTS.md` I/O. Each name
ends with the Host's owner tag, a hash of its state database path; a Host
refuses to make one when its root is inside a git checkout and removes or
sweeps only a real folder directly under that root that carries its own tag.

## Host settings

The run defaults a Host keeps for every client
(`packages/protocol/src/host-settings.js`): the default model, speed and
reasoning effort, the enabled models per Provider, the default permission
mode, change checkpoints and the model for generated titles and git text,
named as the desktop's own settings are. With them the Host keeps the **MCP
servers** its runs are given. Both are rows in the state database
(`host_settings`, `host_mcp_servers`, `packages/host/src/host/host-settings-store.js`);
the servers' secret values are not, but are in the owner-only **secrets
file** beside the host identity (`host-secrets.json`,
`packages/host/src/host/host-secrets.js`). A definition whose secret is missing reads
as not set and is left out of runs. Only a caller that may manage the Host
reads secret values or changes the settings; every client hears of a change
as a `hostSettings` catalog event and reads them again.

A run's **run configuration** is what its request leaves out, filled in
(`packages/host/src/api/chat/run-config.js`): the request's value, else its chat's,
else its Project's, else its Bot's, else the Host settings'. A model from
the chat, the Project or the Host settings is narrowed to the Host's
enabled models as Dream's renderer narrows one. The model and permissions
are settled when the run is submitted; MCP servers when it runs, so their
secrets are never stored with it. Dream's Settings show and change its home
host's Host settings (`src/components/ide/store/host-settings-sync.ts`); the
desktop offers its own once, to a home host that has none.

## Hub API

The Operations a Host offers any client, and the only ones an app outside
Dream needs: Projects, Chats, runs, approvals, worktrees, files, settings
and events, each a row of the **Operation table**
(`packages/protocol/src/hub-operations.js`, the Protocol's): a name, a zod
input and output, the scope it needs, its reach, and whether it is offered
over MCP. What each runs on the **Hub** (`packages/host/src/host/hub.js`) is the
Host's, by name (`packages/host/src/api/hub/operations.js`). The HTTP binding (`packages/host/src/api/hub/hub-routes.js`)
serves each at its Route table row under `/api/v1/`, marked `hub: true`
(`packages/protocol/src/host-routes.js`); its input is the path parameters, the
query and the JSON body as one object. The Host makes every id, path, model
and timestamp a caller leaves out. A **run** started with a request id is
started once however often it is sent (`runs.start`); reading it may wait
up to 60 seconds for it to end (`runs.get`), and answers with its status
(`queued`, `running`, `waiting`, `finished`, `failed`, `stopped`,
`interrupted`), its last assistant text and its pending approvals.
**Events** (`events.subscribe`) are the catalog channel as server-sent
events, each with its `epoch:seq` cursor as its id, resumed from a cursor or
`Last-Event-ID`. The local listener takes the launch token in its own
header or as a bearer token, and both listeners an App token, under its
Grant: each Operation names what it reaches (`reach`), checked before it
runs. The **MCP binding** (`packages/host/src/api/hub/hub-mcp.js`) offers each
Operation marked for MCP as a tool at `/api/v1/mcp`, named for it with `_`
for `.` (`runs_start`), listing only what the caller's Grant could use;
both bindings call `invokeOperation` (`packages/host/src/api/hub/invoke.js`), so an
input answers the same either way. A **turn's Operations**
(`TURN_OPERATIONS`: `orchestration_capabilities`, `delegate_task`,
`task_status`, `task_cancel`) are the same table's rows for an agent in a
Chat run, offered only in that turn's own scope
(`packages/host/src/api/chat/delegation.js`) and reaching its Chat and the tasks it
delegated. A Host that has them says `hub-api` among its capabilities.

The Hub API holds still within `/api/v1`: an Operation may accept more (a
new optional input field, or one it no longer requires), answer more (a
new output field, or one it now always sends) and be offered over MCP too,
and nothing else; it is not removed, renamed, moved or narrowed. The
**Protocol lock** refuses anything more, so a change an app could not
survive is a new Operation instead.

**Chat housekeeping** (`packages/host/src/host/chat-housekeeping.js`) is the chat
work the Host finishes itself, whichever client started the run: a new
chat's title, written from its first message with the run's Provider and
model and saved only while the chat is still untitled; its `updatedAt` at
each turn's end; and a removed chat's checkpoints, dropped (all of a
Managed folder's once the folder itself is removed). A catalog write that
sends a chat back untitled keeps the title it has, so a client that read
the chat before its title arrived cannot erase it. Dream's window does none
of these; on a Host that says `hub-api` it shows a new chat's title as
being written until the Host's arrives.

## Standalone chat

A Chat not tied to a folder the user picked. Its Project is a **standalone
project** of kind `chat` (`ProjectConfig.standalone.kind`; a Bot's Project is
the other kind, `src/components/ide/project-kind.ts`) whose folder is a **chat
folder** Dream made on the chat's Host, `~/.dream/chats/<date>-<id8>-<owner>`
(`packages/host/src/host/managed-folders.js`). The folder is created with the Project and
refused when the root is inside a git checkout; otherwise it is an ordinary
Project folder, so agents, terminals and checkpoints work in it unchanged.
The Chats view shows the **shown** standalone chat: the active Project
when it is one, else the open one used last (`shownStandaloneChatProject`).
Showing another closes the other open standalone chats, except **busy** ones
(a turn running or waiting on its user, or a shell still running), which
keep working unshown until a later switch finds them idle
(`busyStandaloneChatProjectIds`, `store/standalone-chat-actions.ts`).
Startup keeps one open. The shown standalone chat renders as the **Chats
view**: the **Chats sidebar** (`chats/chats-sidebar.tsx`, mounted by the
shell, listing every Host's standalone chats under date headings) beside the
chat, with no side nav or Git, and the right rail only once the chat folder
holds a file or a terminal, browser tab or panel is open. A new chat
gets a chat folder of its own; a chat branched from one joins its Project
and shares its folder. A standalone
project closes when its last live chat is deleted, and is removed when its
chats are purged; its chat folder goes with it, files included
(`removeChatFolders`). `<owner>` is a hash of the Host's state database path:
every database on a machine shares the root, and a Host removes only chat
folders carrying its own tag: a purged chat's, and empty ones its catalog no
longer lists.
**Converting** a Standalone chat into a Project moves its chat folder to a
new folder the user names on the same Host (`moveChatFolder`; a copy and
removal across devices) and re-points the Project there in the host catalog
(`convertChatFolder`), moving the folder back if the catalog cannot take it.
It is refused while a chat of that Project works or one of its shells runs,
and when the destination exists, has no parent folder or is under the chat
folder root. The Project then opens as an ordinary tab named after the
folder, with the selected Chat focused in the same navigation visit.

## Bot

A named, persistent agent on one Host: its instructions, its model and
permission limit, and its memory. Its record is a row in the
Host's `bots` table (`packages/host/src/host/bot-store.js`, served by
`packages/host/src/host/bots.js`). Its Project is a **bot project**, a standalone
project of kind `bot`, whose folder is its **bot home**,
`~/.dream/bots/<slug>-<id8>-<owner>` (`packages/host/src/host/bot-homes.js`): an
`AGENTS.md` holding its instructions, `memory/` and `workspace/`. The bot
project, initial chat and record are written together and removed together; every
chat in a bot project is an ordinary chat that can be titled, pinned and archived.
The Bots view shows the **shown** Bot:
the active Project when it is a bot project, else the open one used last
(`shownBotProject`). Showing another closes the other open bot projects
except busy ones, which keep working unshown, as standalone chats do
(`showBotProject`, `busyStandaloneProjectIds`). The shown Bot renders as
the **Bots view**: the **Bots sidebar** (`bots/bots-sidebar.tsx`, mounted by
the shell, the roster of every Host's Bots in creation order, each with its
status on its avatar, last activity, a green dot when one of its chats
finished a turn not yet seen, and unread count) beside the Bot's
chat, laid out as the Code view lays out a Project's: the side nav opens
the Bot's chat history and starts a new chat, and the right rail holds its
**Bot panels** (`bots/bot-profile-panel.tsx`), the right-panel views only a
bot project has (`botActivity`, `botSchedules` and `botMemory`;
`bots/bot-panels.ts`), with the browser
beside them only while the Bot has a page open there. A Bot's terminal,
files, Git and stash are not the user's to open, though its files and
browser still open when something asks (a link to a file, the agent's
browser). Its **Bot header** (`bots/bot-header.tsx`) names the Bot and its
status and opens its settings when clicked, while each chat keeps its own
title and menu (edit, pin, archive) in the chat header. The Bot panels
cover its **activity** (its runs and what it told its user,
one timeline; `bots/bot-activity.tsx`), schedules and memory; its settings
open in the Bot modal (`bots/bot-dialog.tsx`) from the Bot header, Edit or
double-clicking the Bot. Whatever opens a Bot panel (the right rail, a
notification) shows the Bot first, on the view asked for. Menus hold actions
only. The renderer's Bots, inbox state, schedule/run invalidations, and Bot dialog
target live together per Host in `src/components/ide/bots/bot-store.ts` (so
forgetting a Host drops all of them atomically). Opening an already-loaded
Bot chat routes through `revealChat(chatId, "bot")` in a single navigation
visit (falling back to reaching the Bot's Host via `showBot` first when
unloaded), and desktop notification clicks dispatch from one listener in
`src/components/ide/activity-notifications.ts`.

**Bot memory** is the Markdown under the bot home's `memory/`
(`packages/host/src/host/bot-memory.js`): an index, `MEMORY.md`, and topic files the
Bot maintains through its memory tools (`memory_list`, `memory_read`,
`memory_write`, `memory_delete`), which keep `MEMORY.md` updated automatically.
Its Memory tab (`bots/bot-memory-panel.tsx`) backs editing with a dedicated
`FileEditorSession` (`botMemoryEditorSessions` in `src/components/ide/ide-store.ts`),
isolated from the Files panel's tabs, so unsaved drafts survive closing or
switching the Memory panel and share background revalidation and conflict/reload
handling with Files. The
**Bot context** (`packages/host/src/host/bot-context.js`) is its instructions, the
index (at most 8 KiB) and the rules for keeping memory, put in front of a
turn whose Provider session may not have it; the session keeps the
fingerprint of what it was given.

A **Bot schedule** (`packages/host/src/host/bot-scheduler.js`, times in
`packages/protocol/src/bot-schedule-times.js`) is when a Bot works on its own: a
cron expression in a timezone, an interval or one time, with what to do and
what happens to a time missed while the Host was down. Each time it fires
is a **Bot run** (`bot_runs`): a run chat in the Bot's Project and its Chat
run, or a record of why it did not start (skipped or missed). A Bot's
**run history** keeps the newest 20 runs of each schedule and every
**pinned** run; older runs go with their run chats.

A Bot run is **unattended** (`botRun` on its Chat run request, a task it
delegated included). Every turn in a bot project runs at no more than the
Bot's **permission limit** (`packages/host/src/host/bot-permissions.js`). The run
scheduler (`packages/host/src/api/chat/run-scheduler.js`) gives each approval an
unattended Chat run asks for 30 minutes; one left unanswered ends that turn
and fails that Chat run with "Approval expired." (a delegated task's parent
run learns of it as of any failed task). Ordinary chats get no such
deadline. When the desktop's window is closed and its home Host says a
schedule will run, the window is put away in the **tray** (hidden; minimized
on Linux) if a tray icon can be made, so the home Host it started keeps
running (`electron/desktop-tray.js`).

**Bot tools** (`packages/host/src/api/chat/bot-tools.js`) are what a turn in a bot
project gets besides the delegation tools, in the same orchestration scope:
its memory (`memory_list`, `memory_read`, `memory_write`, `memory_delete`,
auto-allowed across providers because they stay inside the Bot's `memory/`),
its own schedules (list; make, change and cancel those it made itself, up to
10 enabled, each run at no more than the **permission ceiling** of the turn
that made or last changed it), its recent runs, and `notify_user`. Every turn
in a bot project goes through the run queue, which opens that scope; the
native session is stamped with the **tool set** it started with, by name
(`orchestrationToolSet`).

A **Bot notification** (`bot_notifications`,
`packages/host/src/host/bot-notification-store.js`) is what a Bot told its user: a
message it sent with `notify_user`, or a Bot run of its that failed or waits
on an approval. Nothing else makes one; a run that ends well is silent.
Each Bot's **inbox** lists them; read state is the Host's, shared by every
client, and a notification is **delivered** (shown as a desktop
notification) by the one client that claims it first.

## Branch deletion

Deleting a local branch (`packages/host/src/api/project-git/branches.js`). A branch is
**merged** when every commit is in the repository's base branch, locally or on
its remote. A merged branch can simply be deleted; an unmerged one (a
squash-merged pull request's branch looks like one) only against a **confirmed
head**, the commit the **delete preview** showed, so a branch that has moved
since is kept. The current branch, the base branch and the main checkout's
branch are never deleted. A branch checked out in a linked worktree goes only
with that worktree. Remote branches are not touched.

## Project runtime state

The maps the store keeps per project outside the project record: refresh
keys, terminal sessions and their status, browser tab loading, the draft
chat. They are registered in `store/project-runtime-state.ts`, which is
what closing or purging a project drops; a new per-project map is added
there, once. The workspace document reports Projects that close as well as
Projects that are purged, including changes from a Host catalog. Both reach the store through
`commitWorkspaceRemoval`, which stops the removed projects' terminals and
then drops their runtime state, so no path that removes a project or chat
leaves a shell or a map behind.

## Chat

One conversation with an agent inside a project. `ChatConfig`, `chatId`.
Every open project has at least one live chat, and the project's UI names
which one is active. A chat is **soft-deleted** when `deletedAt` is set.
A **draft chat** is an empty chat a project shows again on "new chat"
instead of creating another (`draftChatIdByProject`); a chat stops being
one once it has messages. A **default chat** is the chat a project gets
when it has none, built by `createDefaultChatConfig` in the codec from the
workspace's default model.

Older code calls this a _thread_; the chat runtime calls a running one a
_session_; _remote conversation_ is the provider's id for it (see Provider
session). All of them mean chat.

**Chat attachment files** (`packages/host/src/host/chat-attachments.js`) are a chat's
non-image attachments saved beside the state database for agents to open. The
transcript holds the bytes, so the files are a cache: each turn rewrites what
is missing, and they are removed once the chat's row is gone. Claude uses them;
other providers still write per-turn temporary copies.

Temporary attachment files belong to the Agent turn from preparation through
provider completion. A failed preparation or a stopped turn releases them too;
a client ceasing to observe the turn does not. Attachment content descriptions
use the same decoding and naming rules whichever Provider reads them.

## Chat transcript cache

The transcripts this client currently holds for its chats. It owns both the
first load of a transcript and refreshes when the host catalog says it changed.
A transcript is **known saved** only when its retained messages match a saved
snapshot; merging in a local answer can make it unsaved again. Live consumers
and unsaved messages protect a transcript from eviction.

The chat view loads the latest **transcript page** (40 messages, a soft
1 MiB byte budget that keeps at least one complete message). Row cursors
load earlier history. `transcriptPageByChatId` records the loaded boundary;
branching explicitly loads the full transcript, host dispatch reads full
history, and saving a partial page merges by message ID on the writer.

## Chat activity

What a Chat is doing, as this window's sessions and its host both see it
(`src/components/ide/chat-activity.ts`). There are three questions, each with
one answer:

- **Running:** a turn runs, followed here or not. Another client's turn
  counts.
- **Waiting on its user:** a question or tool approval is open, here or on
  the host.
- **Accepts a message:** no session here streams the chat and no message is
  being sent to it from here (Chat submission). A turn on the host does not
  block a message, because the host queues runs.

Whether this window's own session is busy, and which transcripts it keeps, are
about this window rather than the chat, so the chat runtime and the
transcript cache answer them.

The running and approval flags reported by a Host retain its connection ID.
Its next catalog replaces its own flags, including flags received before a
Chat row arrived. Other Hosts keep theirs. Purging a Chat removes its flags.

## Chat submission

How a message is sent to a Chat, whoever sends it: the composer, a stash
item, a saved prompt or review feedback
(`sendChatMessage` in `src/components/ide/chat/chat-submission.ts`). One gate
decides whether the chat takes the message; a message is **refused** when its
chat is gone, deleted or not in the active project, when it is empty, when a
message to the chat is still being sent from this window (**busy**), when the
project's host is away, when the provider CLI is missing, or when no model is
enabled. A chat that streams or runs a turn still takes one; the host queues
it. A message that passes is serialized with its skills and the chat runtime
starts its turn. The answer is a value: sent, refused with its reason, or
failed with its error; the chat's banner says the same, except when busy.
The composer's message is the submitted version of the chat's draft. Its receipt
retires that version, keeping newer edits and returned messages. Other
senders let go of theirs when they send, so one that is not sent joins the
chat's draft. Store actions reach it through the submitter it registers with
the store.

## Chat turn outcome

What a Chat's last turn came to (`src/components/ide/chat-turn-outcome.ts`):
its **turn status** (running, waiting on its user, finished, failed or
interrupted, kept across reloads), its **unread mark** (the turn ended while
the chat was not shown, until the user sees it) and the message on its
banner. Two sources report turns: this window's session while it follows one
(how it ended, what it asks), and the Host catalog's `turn` and `approval`
events. The Host can report the ending to windows that never followed the
turn. A turn both sources report is one turn. It ends when the last source
does, using the Host's settled ending when present. Notifications watch
the turn status.
Chat activity, not this, answers whether a chat runs or waits now.

## Live transcript

What a chat panel shows of its Chat's runtime session while a turn streams
(`getChatSessionView` in `src/components/ide/chat/chat-runtime.ts`): the
session's messages, published at most once per stream update interval
(50 ms), and its status and error at once. The session reads its `Chat`
once per update, for its own bookkeeping and every panel; a panel watches it
only while its Project is shown (`useLiveTranscript`), so a hidden column or
a Project in the background is not rendered again by a running turn, and
reads the session afresh the moment it is shown. Session files are worked
out per message object, so a live turn re-reads only its own message.

## Workspace document

One client's **workspace**: which projects (on which hosts) are open or
closed, which chats are open, the draft per project, which project is
active, which Host is active (`activeHostId`), and the last active project
per Host (`lastActiveProjectIdByHost`). Moving toward holding only that view;
projects, chats and transcripts themselves belong to the host catalog (today
the document still carries them):
`store/workspace-document.ts`. Every operation on it (open, close, set,
reorder on a Host, cycle on a Host, show the Code view, switch Host,
activate and remove projects; remove a host's projects; apply a host's
catalog changes, load a host's catalog, adopt a project the host refused;
restore at startup; add, add beside, branch, focus, delete, remove, restore
chats; close, reorder and size chat columns; toggle multi-chat) is a pure
function ending in `settle`, which enforces the invariants the app relies
on: every open project has a live chat, its active chat is one of them, its
open chats are live chats of that project with the active one among them,
the active project is open, and `activeHostId` matches the active project's
Host whenever one is active. Only a Project opened as a folder shows its
chats side by side (multi-chat); a standalone chat's and a Bot's show one at
a time, per Host. An operation that can take projects or chats out returns a
**workspace removal**: the next document and the ids of everything that
left it. The zustand actions are thin wrappers around these operations; the
main process settles persisted state with the same codec primitives, and
raw rows from a host are validated by the codec's `decodeCatalogEntries`
before the document settles them. Rows the document already holds are not
decoded again, a row arriving equal to the held one is the held one, and a
list whose rows all held keeps its identity: a host's change to one chat
replaces that chat alone, and a catalog reloaded unchanged changes nothing
the store or the save scheduler would notice.

Revealing an existing Chat resolves its ID against the current document after
any required Host reach. Search may reopen its Project and restore a deleted
Chat. The Chats view may swap standalone Projects. Notifications and navigation
history visit live Chats in open Projects. The Project and Chat become active
in one published document, so the navigation history records one visit.

## Provider session

The provider-side identity of a chat's conversation, used to resume it:
`remoteConversationId`, `remoteConversationModel`,
`remoteConversationModelSpeed`, `remoteConversationProjectPath`. Not a chat.
Older code and docs call this the _remote session_; "remote" there means the
provider's side, never another machine (see Host).

The host retains one handle and transcript-coverage fingerprint per chat
and provider in `provider_sessions`. Returning to a provider resumes only
an unchanged covered prefix, with missed text and tool results supplied as
context; invalid coverage reconstructs. Supported adapters keep sessions
across model changes. A **native fork** creates an independent provider
session at the source assistant message's recorded native boundary;
unverified or unsupported boundaries reconstruct from canonical history.

Each Agent turn's Provider session (`packages/host/src/api/chat/provider-session.js`)
decides what the turn starts from. It tells the adapter which native session
to resume and what the provider missed (the **handoff**), then keeps the
session the turn reported. A turn starts in one of four ways: **resumed**;
with a **delta** handoff; from a **native fork**; or **reconstructed** from
the full history. Its message records which as its **context transfer**,
taken from the adapter's report. So when the provider no longer has the
session, the message records the reconstruction that actually happened. The
chat row's copy of the session is a mirror for "Continue in terminal";
nothing reads it to decide a resume.

The **Turn prompt** (`packages/host/src/api/chat/turn-prompt.js`) decides what a turn
sends once the adapter knows whether it resumed: the latest user message
with the references, the handoff and the current turn's attachments, or else
the history reconstructed as a bounded transcript without the handoff, plus
a dispatched skill's slash prefix. Text-prompt adapters send its text in
their own framing; Claude takes the decided messages and context and encodes
them itself. Adapters keep their native probe, their native session handling
and their report of how the turn started.

## Protocol

What a Host and every client both need to interoperate, and nothing either
keeps to itself: `packages/protocol` (`@dream/protocol`). The Route table,
the protocol version and capabilities, scopes, every route's request schema
(`schemas/`), the Hub API's Operations, how a client verifies a Host
(`host-verification.js`), the turn stream's contract, model choice rules,
and a Project's and a chat's catalog entries (`catalog-entries.js`: the
rows a client writes and the entries a Host answers with). Plain ES modules
with no Node built-in, no browser global, no React and no import from
outside the package (`scripts/package-boundaries.test.js`). The renderer
reaches a Host only through it: nothing under `src/` that ships imports
from `electron/`. Its route responses, catalog events and host socket
messages are TypeScript types in `types/`, imported as types only; a field
whose shape is another library's (a parsed diff, an AI SDK message) is a
type parameter the client fills in. The catalog event kinds
(`catalog-events.js`) and each socket channel's messages
(`host-socket-messages.js`) are also lists, which a Host publishes nothing
outside of and a client ignores anything outside of.

The **Protocol lock** (`packages/protocol/protocol-lock.json`, written by
`pnpm protocol:lock` from `scripts/protocol-lock.mjs`) is the Protocol as
released: the version and capabilities, every route by method and path,
every Hub API Operation's binding and input and output JSON Schema, every
request schema, the event kinds, the socket messages and every type, without
descriptions or comments. A test fails while the code differs from it and
says what each difference needs: something an older peer can ignore needs a
new capability (or a raised version), anything else a raised
`HOST_PROTOCOL_VERSION`, and a Hub API change other than gaining optional
input or output is refused.

The **desktop's shared code** (`packages/desktop-shared`,
`@dream/desktop-shared`) is what the renderer and the desktop's own process
share and no Host needs: the IPC channels, theme preferences, saved host
connections, how a route to a Host is dialled and supervised, locales, and
the client's saved workspace (`persisted-state-codec.js`). The Host loads
none of it; the boundary test holds its whole import graph to that.

## Host

The machine whose filesystem, agent CLIs and terminals a project uses. The
**local host** is the machine Dream's window runs on; an **SSH host** is
another machine Dream reaches over SSH; a **paired host** is one reached
over HTTPS with a device session. Not to be
confused with a provider session, which lives on the provider's side
whatever the host.

The **Host package** (`packages/host`, `@dream/host`) is the Host's code,
version and dependencies, apart from any client's: `src/host` (the Host's
own modules), `src/api` (its routes), the storage engine and the migrations.
A desktop uses it only through its public entries: `@dream/host`
(`src/index.js`), `@dream/host/state` and `@dream/host/storage`. The **Host
version** is its package's: a runtime has it built in, and a desktop ships
and installs over SSH the Host version it pins (`HOST_VERSION`). Its
runtimes and installers are published with the `v<version>` release. The Protocol it imports is provided by what ships it (the
desktop declares it, the runtime bundles it), as for desktop shared code.

**Host reach** (`src/components/ide/store/host-reach.ts`; the app's owner is
`hostReach`) answers whether a host is **ready**: connected with its catalog
in this window. An SSH or paired host is ready when main reports it
connected and its catalog is loaded; the home host, which is not in the
store's `hosts`, when the connection supervisor says `ready` and the
workspace is hydrated. Every "is the host there" asks it (`isHostReady`):
a host away, opening a project, standalone chats, chat search. **Reaching**
a host resolves at once for the home host and a ready one, and otherwise
connects it and waits for its catalog. A host is **connected** when only its
transport is up: what listing its folders needs, and, with the home host
always, what connection recovery picks (`recoverableHostIds`). The owner
also follows host state: catalog events from the home host and every host
with its catalog loaded, watched again when its route changes; this
window's browser lent to SSH hosts and a detached home host, never over
HTTPS or in a browser client; and main's host status reports.

An **SSH prompt** belongs to the connection attempt that asked it, even when
several Hosts connect at once. Declining it cancels that attempt alone;
replacing or disconnecting the attempt makes its late answers ineligible.

## Host identity

Who a host is, however it is reached (`packages/host/src/host/identity.js`): a
**persistent host ID** and an Ed25519 key pair, created once per host state
database (`host-identity.json` for `dream.db`, `<database>.host-identity.json`
for any other database) and kept across restarts, runtime upgrades and address
changes.
The **host descriptor** (ID, key fingerprint and public key, protocol,
capabilities, version; no paths or credentials) is listed with every
catalog, and a client checks it before applying that catalog. An ID match
is a consistency check, not authentication: the route vouches for the host
(this app's own process, an authenticated SSH session). A route that cannot
vouch for it verifies the key instead.

**Host verification** (`packages/protocol/src/host-verification.js`) decides
whether a host is the one pinned for a connection: the same host ID and,
when a fingerprint is pinned, the same fingerprint; a host that reports none
does not match. Every route, the SSH modules, the home host attachment and
saved host connections ask it, each with its own wording and timing. It also
owns the protocol check, the host-info probe and the check that a route's
catalog names the host just verified.

## Machine switcher

The header control (`src/components/ide/header/machine-switcher.tsx`) that switches
the Workspace document's `activeHostId`, scoping the Code tabs, Chats sidebar,
Bots sidebar and Open Project dialog to that machine while showing live status
and background activity dots for every other machine. `store/workspace-document.ts`
owns `activeHostId` and `lastActiveProjectIdByHost`.

## Dream Relay

The optional, self-hosted, single-owner end-to-end encrypted relay package
(`packages/relay`, `@dream/relay`) and shared WebCrypto tunnel protocol
(`packages/protocol/src/relay-crypto.js`, `packages/protocol/src/relay-mux.js`).
Authenticated by a required `DREAM_RELAY_KEY` API key (`Authorization: Bearer`
for desktop, CLI, and bespoke clients; `POST /relay/auth/unlock` HttpOnly
cookie for browsers; no user accounts or public registration). A Host with
remote access enabled (`packages/host/src/host/relay-client.js`) registers for
a per-machine `machineToken`, opens one persistent outbound WebSocket to the
relay, and dispatches decrypted HTTP/SSE and host-socket traffic directly into
Hono and `hostSocket`, authenticated by X25519 ECDH + the Host's Ed25519
identity key. Desktop connects through `electron/connections/relay-route.js`
and `electron/connections/relay-config.js` (encrypted `safeStorage`); the
browser client connects through `src/lib/connections/relay-web.ts` and
`src/components/remote/relay-unlock-screen.tsx`. See `docs/relay.md`.

## Saved host connection

One client's record that a **client connection ID** reaches a persistent
host, and by which **routes** (`packages/desktop-shared/src/host-connections.js`,
`hostConnections` in persisted state). The connection ID is what that
client's projects, workspace rows and requests name a host by: `local`, a
legacy SSH id, or a remote connection id. A **route ID** names one way of
reaching the host (local, SSH, or paired HTTPS). The record is saved on the route's
first verified catalog load; until then a connection routes by its ID
alone. After that, a route that reaches another host is refused. A second
connection that authenticates the same host merges its routes into the
existing connection. A catalog whose project or chat IDs collide with another
host's is refused. The local
route is never refused. Device and session IDs belong to remote
authorization, which is a separate concern.

**Routes to dial** (`packages/desktop-shared/src/routes-to-dial.js`) are what connecting
a saved host sends the main process, and the one shape the desktop bridge
carries for it: each route in preference order, an SSH route with its target
from Settings, and the host it is pinned to. It is also the one place a saved
SSH route is read against Settings. The main process checks the shape once
(`readConnectRequest`). A connection the route supervisor refuses for good
reports why (`refusal`: unauthorized, identity or protocol), and the renderer
maps it to `unauthorized` or `incompatible` in one place
(`connectionStatusOf`).

A saved connection edit is accepted against the current connection, after
verification. An accepted edit or removal supersedes verification already
under way; its late result cannot restore a removed route or Host. Credentials
and SSH settings go only when no saved route still uses them.

## Home host

The host a client's `local` connection reaches. On the desktop it is the host
running on the desktop's database, found from its state lock whoever started
it, or else one the desktop starts (`createHomeHostAttachment` in
`electron/desktop-host.js`: `dream-host serve --owner desktop` in its own
process); with `DREAM_HOST_MODE=in-process` it is the host inside the app
(route `local`). The desktop manages only its own process: a host a desktop
started is stopped when it quits and replaced when its version differs; a
host the user started with `dream-host` is attached to and left running. The
attachment verifies the state database owner and the existing host identity
before forwarding requests. In a browser it is the
paired host serving the page (route `origin`), pinned like any address.
Projects without a `hostId` live on the home host. A desktop always has one.

The **home host interface** (`HomeHost`, `packages/host/src/host/home-host.js`) is
what the desktop launch holds as its home host: `mode` (`detached` or
`in-process`), `processSessions` (the processes in the desktop's own
process; none for a detached host), `listen`, `startRemoteAccess` and
`close`. The host in this process (`createHost`), the **host attachment**
(`createHomeHostAttachment`, the edge to a host in its own process) and the
**in-process fallback** (`withInProcessFallback`: the attachment or, when it
cannot start and nothing holds the data, a host in this process) all
provide it. A daemon holds `createHost` with two members more:
`getHostDescriptor` and `isBusy`.

## Host mode

How a desktop launch runs its home host (`electron/desktop-host-mode.js`):
`DREAM_HOST_MODE=in-process` when set; the host in this
process while the workspace shares the state database's writer; otherwise
**detached** (the Home host in its own process). It is not a setting in the
app.

## Desktop startup

What a desktop window waits on at launch is `electron/renderer-server.js`'s
`start()`: the home host and the renderer start together. In production the
window loads at once, and the renderer's server holds `/api` requests and
socket upgrades until the host listens (`whenHostListening`); in
development the window waits for Vite and the host both, since Vite's proxy
cannot hold a request. A host that cannot start, nor fall back to the
desktop's process, still ends the launch. The catalog then loads as it
always has: the window's first catalog read waits for the host.

The order around `start()` is `electron/desktop-launch.js`'s, built with
Electron's parts passed in: before it, the workspace database, its lock, the
save queue and the home host (at import); then the ports, `start()` and
remote access once the host listens, and the install id; at quit, the
teardown from the host to the workspace lock. `main.js` calls each at its
point in Electron's lifecycle and keeps the windows.

## Host options

Every option a host starts with (`packages/host/src/host/options.js`): a flag and an
environment variable each, resolved flag, then variable, then a setting the
host saved (remote access), then the default, with the source of each value
kept. `dream-host help` and the table in `docs/host-service.md` come from it.
Options belong in documentation, not the app. Remote access set by
`--remote-port` reports where it came from, and Settings shows it read-only
with the reason.

## Connections settings page

Desktop only; a browser client does not have it. Groups three sections:
**Remote access** (`src/components/ide/settings/remote-access-section.tsx`,
optional self-hosted relay URL + API key, this computer's outbound relay
switch, and other hosts discovered on the same relay), **App tokens**
(`src/components/ide/settings/app-tokens-section.tsx`, scoped bearer
credentials for this host's Hub API and MCP endpoint), and **SSH hosts**
(`src/components/ide/ssh/connections-settings-section.tsx`, direct OpenSSH
connections to remote servers). Dream never changes another machine's sharing;
that is done on that machine (its own Dream, or `dream-host remote`).

## Connection runtime

The client's way to reach its hosts (`src/lib/connections/`). The **client
platform** (desktop or web) supplies the workspace storage (main-process IPC,
shared IndexedDB for direct paired origins, or per-machine IndexedDB for web
relay), the home route (including a per-machine `relay` route on web relay),
desktop-only services, and the **host transport** adapter (direct HTTP/WS or
the E2EE relay tunnel, carrying socket tickets through). The **host
endpoint** layer is the only place a credential is attached: the launch
token on the desktop, the session cookie in a browser. It accepts only a
host's `/api/` paths, never follows a redirect, and never counts an HTML SPA
fallback as a live host. The **connection supervisor** keeps each host's
connection state (`connecting`, `ready`, `reconnecting`, `unauthorized`,
`incompatible`, `offline`), apart from catalog readiness, and turns lifecycle
signals and fatal `refused()` verification failures into resumes or blocks:
sockets replaced, catalogs refetched, running turns followed again.

A connection's **selected route** is the verified route currently carrying its
requests; a **fallback route** carries them while a more preferred route is
unavailable. A **route adapter** opens one link over one route and reports it
lost; it never reconnects (`electron/connections/ssh-route.js`,
`electron/connections/https-route.js`). The **route supervisor**
(`packages/desktop-shared/src/route-supervisor.js`) owns everything above the link: the
readiness sequence (authorize, pinned host, catalog probe, protocol check,
catalog names the host), which failures are fatal (a 401 or 403 is), the
pinned host identity, selection, and retry with backoff. The **desktop
connection adapter** (`electron/connections/desktop-connections.js`) holds one
supervisor per host and the stable local port relays for its forwards,
independently of the host's process lifetime. A native **device credential**
is a private grant for one verified host and HTTPS origin, separate from
exported connection metadata.

**Connection recovery** coordinates those resumes per host. Refused hosts
remain quiet until their credential or route changes. Replacing a connection
invalidates pending work from the old connection; chat observation resumes
after the fresh catalog is accepted. Recovery never resubmits a write.

## Browser client

Dream's renderer in a plain browser, served by a personal `@dream/relay`
instance (`packages/relay/src/server.js`) or by a direct host remote listener
(`packages/host/src/api/client-assets.js`). Against a personal relay, it
unlocks with the relay API key on `src/components/remote/relay-unlock-screen.tsx`
(exchanged for an HttpOnly cookie), connects to any online host over an E2EE
tunnel (`src/lib/connections/relay-web.ts`), keeps its workspace in IndexedDB,
and locks from the Machine Switcher or Settings. It has no SSH hosts and no
webview browser. It is for a computer's browser: Dream has no phone layout
(mobile is a separate, future project).

## Workspace database

The desktop's own SQLite file (`<name>.workspace.db`,
`electron/workspace-database.js`): its config and settings, saved prompts
and workspace rows. It sits beside the host's state database, which holds
the catalog. Each file has one writer: the desktop's save queue for the
workspace, the host's for the catalog. Every write to either file is a named
**state write**, the Host's in its **write set**
(`packages/host/src/host/state-writes.js`), the write side of the catalog's
named reads, and the desktop's in its own (`electron/workspace-state.js`).
The save queue takes a write by name, in order with the rest, and its worker
runs it in a transaction of its own. A desktop that shares its database
with its in-process host takes both sets on that one queue and lends the
host the queue. One host runs per state database,
held by its **state lock** (`packages/host/src/storage/state-lock.js`): an exclusive
SQLite transaction on `<state db>.host-owner` that the operating system
releases however the host ends, described by `<state db>.host-lock` (who
holds it). One desktop runs per workspace database, by the same lock on that
file. An existing workspace moved out of the
state database once, from a backed-up copy, leaving the original untouched.

The **storage engine** (`packages/host/src/storage/`, `@dream/host/storage`)
is what both files are stored through, and it names no table: opening a
file and migrating it from the migration folder its opener gives (one set,
the Host's, for both files), the save queue and its worker, read pools and
their workers, and the state lock. A queue is created with the write sets
it accepts and the owner's worker entry that serves them
(`host/catalog-save-worker.js`, `electron/workspace-save-worker.js`), so a
bundled runtime loads no module by path. A state database from before the
relational schema is split into catalog and workspace by the desktop at
startup (`importLegacyStateDatabase`), while no Host holds it.

## Edge listener

The desktop's API port when its home host runs in another process
(`electron/desktop-host.js`): it forwards the home host's HTTP/streams and
socket, replacing the desktop token with the host's token. SSH forwarding and
browser tool execution stay in the desktop. Closing the edge detaches its
clients; host turns and terminals keep running in a host the user started. A
fresh desktop discovers surviving terminals for its known projects.

Keeping a host running without the desktop is the user's: `dream-host serve`
under their own service manager (`docs/host-service.md`). Dream manages no
services.

## Remote access

Whether and how a host is reachable remotely (`packages/host/src/host/remote-access/remote-access.js`,
backed by `packages/host/src/host/relay-client.js` and `packages/host/src/host/relay-control.js`,
with relay URL validation in `packages/protocol/src/relay-url.js`). By default,
remote access uses an optional, self-hosted personal relay (`mode: "relay"`):
the host stores its relay URL and per-machine `machineToken` beside its state
database and keeps one outbound E2EE WebSocket open to the relay. Configured in
Settings > Connections on desktop, or with `dream-host remote on --relay <url>`
on a headless machine (`DREAM_RELAY_URL` / `DREAM_RELAY_KEY`). The host reports
one **phase** (`off`, `checking`, `ready` or `notReady`), the address to show
and any start-up options that lock it (`lockedBy`); Settings,
`dream-host remote` and the host's log read those through
`packages/protocol/src/remote-access-view.js`. Started with `--remote-port` and
`--remote-origin`, a host instead serves direct paired devices through the
user's own reverse proxy for that run (`mode: "proxy"`).

## Device session

A paired device's credential on one host (`packages/host/src/host/auth/`). A
**pairing** is minted by the host's local operator (holding the launch token)
or by a device with `manage`. It is a short code (8 characters) that works
once and expires after ten minutes; attempts are rate limited host-wide.
Entering it on another computer, with the host's address, creates a
**session** at once: whoever created the code approved it. The session has
**scopes**, a ladder of `view`, `operate` and `manage`. The device keeps
the token: as an HttpOnly cookie in a browser, or in OS secure storage for a
native client. The host stores only a verifier of the token, written through
the save queue. A session expires after 30 days unused. Renewing it never
changes the credential. Revoking it closes its sockets and streams at once.
Socket tickets are bound to the principal that asked for them.

## App token

An app's own credential on one host (`packages/host/src/host/auth/host-auth.js`,
stored by `app-token-store.js`): `dapp.<id>.<secret>`, sent as a bearer
token to either listener. Made by the local operator or a `manage` caller,
with `dream-host token create`, in Settings > Connections, or by an
**app pairing**: a pairing code made with a Grant, which the app exchanges
for its token instead of a session. The host keeps only a verifier, records
its last use, and ends it on revocation or at its optional expiry, closing
its streams and sockets at once. A token made by another token gets no
more scope, reach or ceiling than its maker and does not outlive it; a
token may pair apps, never a device.

## Grant

What a principal may do (`packages/host/src/host/auth/grants.js`): its **scopes**,
its **Project reach** and its **permission ceiling**. The launch token and
a Device session reach every Project with no ceiling; an App token carries
its own. **Project reach** is `all`, `own` (the Projects its token created,
recorded in `project_owners`, and the worktrees it makes of them; their
chats, delegated tasks included, are inside them) or named Projects.
Outside its reach a Project does not exist to the caller: the Hub refuses
it as not found and leaves it out of lists, and the catalog channel's view
(`grantView`, `packages/host/src/host/catalog-view.js`) drops its events. A token
whose reach is not `all` may call only the Hub API; every other route takes
folders by path, and the routes for this machine alone are not found
(`packages/host/src/api/shared/grant-guard.js`, the one check both listeners run). The
**permission ceiling** is the most a run it starts may do: a request carries
it as `grantCeiling`, and resolving the run (`packages/host/src/api/chat/run-config.js`)
caps its permission mode to it, delegated tasks included, as a Bot's
permission limit caps a Bot's. Reach is not a sandbox: an agent runs as the
host's user, and the ceiling is what bounds it. An App token may also name
**origins**: browser pages there may use it, bearer only.

## Remote listener

The host's reverse-proxy HTTP listener, for paired devices (`packages/host/src/api/remote-app.js`),
and its E2EE relay HTTP app (`createRelayApiApp`, `packages/host/src/api/app.js`)
both share `registerHostRoutes` (`mode: "local" | "remote" | "relay"`),
request-context auth (`setRequestAuth`, `packages/host/src/api/shared/grant-guard.js`),
request activity tracking, and startup route-policy verification (`assertRoutePolicy`,
`packages/host/src/host/auth/route-policy.js`). The remote listener checks the Host
header and the Origin, authenticates each paired session or App token, and
enforces the route policy (which gives every served route the scope its route
table row names, and an App token's Grant); a cross-origin request is accepted
only with an App token naming its origin. By contrast, requests arriving through
the E2EE relay tunnel are already authenticated end-to-end by the relay session
and run with full local operator access (`LOCAL_PRINCIPAL`); `assertRoutePolicy`
still verifies that the relay app registers only remote-scoped routes (omitting
both local-only routes and public pairing/proof routes). Host-info, the agents'
MCP endpoints, the window's browser tools and the desktop's SSH proxy are never
registered outside the local listener. The remote listener binds to loopback by
default; a reverse proxy is what exposes it.

## Host catalog readiness

A host's **catalog readiness** means this client has successfully applied its
catalog on the current connection. A connected transport can still have a
catalog loading or a catalog error. Concurrent refresh requests share the load;
disconnecting makes old responses ineligible to update the workspace. Previously
loaded catalog data remains available while the host is away.

Not to be confused with a host's **catalog baseline**
(`src/components/ide/store/catalog-baselines.ts`): what this client last knew
that host's catalog held, its own projects and their chats. Every save is
compared with it, and only the difference goes to that host. A host gets a
baseline when its catalog first loads here; the home host's is the catalog as
loaded at startup, before the workspace is restored. It keeps the baseline
while away, so readiness can be lost while the baseline stays: a host with a
baseline is reloaded against it, one without is loaded afresh. It loses the
baseline only when this client forgets the host.

## Host socket

The one live connection between a client and a host, carrying every kind
of traffic as channels: terminal output and input, host catalog changes,
agents' browser tool calls, and its own resume. A client that reconnects
says where each channel stopped and gets only what it missed. The channels
and their messages are the Protocol's (`host-socket-messages.js`,
`types/host-socket.ts`); either side drops a channel or message type it
does not know.

## Host runtime

Dream's host bundled with its own Node and terminal support, one archive per
platform, installed per version in `~/.dream/host/versions/<version>/`. On an
SSH host Dream installs the runtime of its own version there when it
connects, needing nothing installed first; elsewhere the npm launcher or the
install scripts do (`docs/host-service.md`).

## Host catalog

What exists on one host, owned by that host and the same for every client
that connects to it: its projects (directories on that machine, identified
by the host), their chats and chat metadata, transcripts, provider sessions
and checkpoints. Listed with it are the chats with a turn running and those
waiting on a tool approval (`packages/host/src/api/tool-approvals.js`, announced as
`approval` events on the catalog channel). A turn is written into the host
catalog as it runs, whether or not any client is watching: the request's messages once, then only the
assistant message being written. A transcript save replaces the chat's
transcript from an index on and writes only the rows that differ from what
is stored (`saveChatMessages` in `packages/host/src/host/catalog-store.js`), so
saving a transcript again costs what changed in it. While a turn runs, the
host follows its **turn message** (`packages/host/src/api/chat/turn-message.js`): the
assistant message assembled by the AI SDK's own chat, as the client's is,
whichever Provider wrote it, copied only when it is saved. It is saved at
most once a second while it changes, never over a save still under way; its
end at once. Search reads each
message's prose from `chat_message_text`, written beside the message.

The host reads its catalog through a **read pool** (`packages/host/src/storage/read-pool.js`):
a few reader threads, each with a connection that only reads, opened once
the one writer (the save queue's worker) has created and migrated the
file. The host's own thread runs no catalog SQL; a transcript crosses as
its stored JSON text and is sent as is. The **state bus**
(`packages/host/src/host/state-bus.js`) bundles the read pool, save queue,
catalog event channel and CatalogIndex for the core Host catalog
(`packages/host/src/host/catalog.js`) and its sibling domain stores: Bots,
schedules, runs and notifications (`packages/host/src/host/bot-catalog.js`),
run queues (`packages/host/src/host/run-queue-store.js`), and Host settings
(`packages/host/src/host/host-settings.js`). Contrast the workspace, which is
one client's view of it.

## Repository context

What a host knows about the Git repositories its projects are in, and the
one way it runs git (`packages/host/src/api/project-git/repository-context.js`).
**Stable facts** (a project's repository root, the remote, the default
branch, a branch's base) are read once and remembered for a while.
**A branch's base** (`baseOf`) is the branch its work goes into, the
default branch unless the caller names one, and which of its local and
remote refs exist; none when neither does. Work is compared with the remote
branch when there is one (what it adds for everyone else: the push preview,
a pull request); a worktree, merged into the local branch, is compared with
that when there is one. One-line ref reads (`ref`, `count`) go through it
too. **Volatile reads**
(status, branches, worktrees) are shared between callers that ask at the
same moment, as every panel does on a refresh, and a summary status is
answered from a full one. Any git command not known to only read makes the
host forget all of it, so nothing read before a write is handed out after
it. Changes made outside the host's git (an agent's shell) show in the next
volatile read; remembered facts catch up when they expire.

## Terminal session

A shell process attached to a project (`__project_terminal__:<projectId>:…`)
or to the browser panel. Not related to a chat's provider session.
The client tracks a typed command until its output goes quiet, then refreshes
the Project's Git and Files panels. This observation follows the Terminal
session when its view is hidden; closing the terminal settles a pending
refresh, while removing its Project cancels it.
One owner, `createTerminalSessionOwner` in `store/terminal-actions.ts`
(the app's is `terminalSessionOwner`), changes a session's pieces together:
the store maps panels render, its output buffer, its command observation and
untouched mark, and its shell through the terminal client. Opening, closing,
discarding untouched terminals, typed input, a Project's close or removal
(`dropProject`) and a Host's removal go through it, and so do host
events: output and its acknowledgement, status, a detached home host's
surviving terminals and their discovery.

## Project resources

What a client reads about one project on one host (git status, branches,
worktrees, log, a file's diff, pull request context, detail and pages, the file list), held
in one cache (`src/lib/project-resource-cache.ts`, the kinds in
`src/components/ide/project-resources.ts`). A resource belongs to a
**group** (git or files) whose **version** is the store's refresh key; a
bump makes that project's group stale, and what is being shown is read
again at once. Reads at one version share, one resource can answer another
(a summary status from a full one), and a kind can be read only a few at a
time (`maxConcurrentLoads`: diffs). Panels read them with
`useProjectResource`; no panel reads a refresh key to decide when to fetch.
Each Project's workspace says whether it is shown (`ProjectResourcesShown`),
and no reader in it is read while it is not, whatever the reader asks: a
refresh key moving for a project in the background costs nothing until it
is shown, when what it shows is read once. So a producer bumps every project
a change may have reached (window return bumps them all) and leaves which
are read to the resources.
Pull-request writes make only their own project's pull-request resources stale,
including every loaded page; drafts and selection survive the refresh. A host
is part of every resource's identity, even when paths on two hosts match.
A Project's Host is `getProjectHostId` (none named is the home Host), and
`projectScope` pairs it with the path; every caller that knows its Project
names that Host. Guessing the Host from a path (`resolveRequestHost`, the
active Project at that path first) is only for callers that have nothing but
a path.

## GitHub pull requests

What Dream asks GitHub about a project's pull requests, on its host
(`packages/host/src/api/project-git/pull-requests.js`, behind two ports: the `gh` CLI
through `runGhCommand`, the one way the main process runs it, and git).
**A branch's pull request** is the one whose head is that branch on the
repository it pushes to: an open one first; a closed or merged one only
while the branch has no newer work. The PR panel and the worktree compare
both ask `branchPullRequest`. A pull request's **checks** come summed up:
unavailable, none, failed (with a count), pending or passed.

## Project git writes

Commit, push, pull, fetch, revert, checkout and creating a pull request,
for one project (`store/git-write-actions.ts`), whichever surface asks.
Each runs on the project's host; one runs at a time per project
(`gitWriteByProject`), and a second is refused; the project's git state is
read again once when it ends; it answers an outcome and never throws, and
the surface decides how a failure shows. Which statuses a summary read
leaves out is `narrowGitStatus` in `packages/protocol/src/git-changes.js`, the
same on host and client.

**Branch actions** (`src/components/ide/git-actions/branch-actions.ts`)
decide which of these writes a branch offers at once, each enabled or not,
from its status, its pull request, whether it is a worktree and whether a
write runs: commit, push or publish, fetch, pull, view or create a pull
request, merge or remove a worktree, and whether the footer's git trigger is
highlighted. Creating a pull request is not offered while the branch's pull
request is still loading, nor beside an open or merged one, nor when the
host found no base branch; a failed lookup still offers it. The footer menu,
the push dialog and the create pull request dialog read it.

## Commit draft

A commit being written (`src/components/ide/git-actions/commit-draft.ts`):
its message, whether it takes unstaged changes, whether the message is
**generated**, and committing it or committing and pushing. The Changes
tab's commit box and the worktree's commit dialog both render one. With
generation on, the message is the project's **generated git text** for the
changes the commit takes (`selectCommitChanges`), kept while generation
may not run (an agent is still writing).

## Generated git text

Commit messages and pull request details a model writes. The host writes
them (`packages/host/src/api/project-git/generated-text.js`, `generatedGitText`):
the prompts, the cleanup of the model's answer, the title and description
written without a model, and the pull request's git reads, over a
`generateText` port (the Provider registry). It remembers commit messages
by the changes as `packages/protocol/src/git-changes.js` names them and the model
settings (30, oldest written dropped), and shares one under way: every
client warms the same message when a turn ends, and a pull request with
"commit, push and create" reuses the one the Changes tab generated. Pull
request details are not remembered on the host.

The renderer (`src/components/ide/git-generated-text.ts`) caches what it
was told, per window, by what it is written from: the Project's Host, the
same changes key, the model settings, and for pull requests the branches,
next step and git version. A failure reaches the caller and is never
cached on either side. A pending or cached answer belongs to its Host,
even when another Host has a Project at the same path; background warming
reads and generates on the same captured Host.

## Changes view

What the Git panel's Changes tab shows beyond the git status
(`src/components/ide/changes/changes-view.ts`): expanded rows, large diffs
rendered anyway, and files hidden by a revert. A reverted file hides at
once, shows again if the revert fails, and otherwise waits for the first
status read after it. Each expanded row reads its diff as a project
resource.

## Persisted state

Everything that survives a restart: projects, closed projects, chats and
their metadata, browser tabs, saved prompts, settings and the active
selections. `PersistedIdeState`. Transcripts (message bodies) are persisted
separately, per chat, and are not part of it. Stored in SQLite by the main
process; the renderer holds it in the IDE store.

The store saves it through its **save scheduler**
(`store/save-scheduler.ts`): a change marks its slice dirty (config, saved
prompts, projects, chats), and a save shortly after sends only what changed
since the last one (`store/workspace-save.ts`): the config keys, saved
prompts and workspace rows that differ, to the main process, and, when
projects or chats changed, the catalog changes to each host. The main
process's save worker writes them and also answers the workspace load, in
order after the writes queued before it, so the main thread never touches
SQLite for the workspace. A change set is the only way the workspace is
written; the import of a pre-relational database writes one too. Which
rows a state has, and their order, is the codec's `workspaceRowsOf`; which
of them to send (whole, moved, removed) is `workspace-save.ts` alone. The theme and install id are written by the same
worker; Electron main only reads them, once, at startup, on a connection
that never migrates.

## Persisted-state codec

The one module that owns the shape of persisted state, on both sides of the
renderer ↔ main seam: `packages/desktop-shared/src/persisted-state-codec.js`. It holds
the defaults, decodes anything shaped like persisted state (rows, an IPC
payload, a legacy blob) into a valid `PersistedIdeState`, encodes live store
state into what deserves to be saved, and maps projects, chats and settings
to and from database rows. A persisted field is added there, once.

A **plain persisted field** is a top-level field stored as one `config` row
whose value depends on no other field (the app view, the chat sort). It is a
row in the codec's `PLAIN_PERSISTED_FIELDS`, its decoder; the empty state,
decode, encode, the `config` rows, the store's initial state, hydration and
save, and the save scheduler's config slice all follow that table. Adding
one is that row, its type, and its setter.

## Chat run

A **chat run** is the durable submission around a turn: its request ID,
queue position, captured input/model/permissions, and lifecycle state.
`packages/host/src/host/run-store.js` owns its rows; `packages/host/src/api/chat/run-scheduler.js`
dispatches one run per chat, after the preceding transcript has settled.
Stop ends the live turn as cancelled and holds queued work; Pause holds queued
work and lets the live turn finish. A failure or a host restart marks the run
failed or interrupted and pauses the queue. A failed or interrupted run
retries only by explicit action; sending a new message instead dismisses it
and resumes the queue in the transaction that records the new run. A duplicate
receipt preserves the queue's pause state. A Pause after enqueue holds even
if the submitting client is still waiting for its receipt.
A run saves only its submission (one row after the transcript it read) and
tells the turn its request is saved, so the turn writes only its assistant
message. The turn's request is prepared once (`turn-transcript.js`): where
the assistant message goes and every Provider session fingerprint the turn
needs, read off one pass over it.

The renderer’s `src/lib/chat-queue.ts` tracks a Chat’s queue from its first
read or control. A Host reset refreshes its tracked queues, including pending
or failed reads. Removing the Chat retires its requests. Moving its Project
to a different Host connection reads the queue again on that connection.
The Host catalog identifies affected queues on each write. A change to
the delegated run shown in a parent's checklist also refreshes that
parent's queue.

## Delegated task

A **delegated task** is a child chat/run linked to its parent in
`delegated_tasks`. The host creates the child and queued request atomically.
`packages/host/src/api/chat/delegation.js` exposes launch, status/results and cancel
tools through run-scoped MCP tokens, or Codex thread-scoped dynamic tools.
Task keys deduplicate within a parent run, permissions are capped by the
parent, and parent Stop reaches descendants. Child results stay in the
host catalog after the parent finishes or the host restarts.
Cancelling a task retires its queued and live runs together, including
a claim still on its way to the scheduler. A later submission to the child
can run. An ordinary Chat Stop holds its unstarted work for Resume.

## Agent turn

One request to an agent provider and everything it streams back for a
single assistant message: prose, reasoning, tool calls, approvals, plan
updates, context compaction, the provider session id and usage. Written by
the **agent-turn writer** (`packages/host/src/api/chat/agent-turn.js`), whose small
interface every provider adapter translates its native events into. The
writer owns the chunk shapes the client receives; adapters own only the
translation.

**Agent turn completion** means its output has settled, its final transcript
and Provider session have been saved, and its checkpoint finalization has
finished. A failed save fails the turn; a failed checkpoint is reported but
does not fail it. Stopping waits for this settlement; a client ceasing to
observe does not stop the host's work.

The **Agent turn ending** is the result the Host reports after settlement.
It records success, a failure with its reason, or an interruption caused by
Stop or Host shutdown. The Chat run queue and observing windows use it.

A **turn lifetime** (`packages/host/src/api/chat/turn-lifetime.js`) is how a
Provider adapter ends its turn exactly once. `streamAgentTurn` makes one
per turn and calls `execute(turn, life, attachments)`: `life.onAbort(fn)`
hears Stop once (at once if it already happened, never after the end),
`life.defer(cleanup)` runs once when the turn ends, in reverse order (at
once if it already ended, which is the late-start guard), `life.done` and
`life.fail` end it with the first one winning, and `life.ended` says
whether it has. Stop alone does not end a turn; the adapter's abort handler
does, after its own interrupt request where the provider has one. The turn
also ends when the promise `execute` returns settles.

A **change checkpoint** is a turn's `before` and `after` snapshots of its
project's files, kept as trees in a per-project shadow repository under the
host's data directory (`packages/host/src/api/checkpoints/service.js`). The service
runs its own git: its writes are to the shadow repository, so they are not
Repository context's. `captureTurnCheckpoint` is what a turn waits on before
its provider starts: the `before` snapshot only, at most 20 s, never past
Stop. A shadow repository's first capture packs the files and trees before
git adds them, since git would write each as its own file.

Behind the writer, every turn's output passes one **output stage**
(`packages/host/src/api/chat/turn-output.js`): consecutive deltas of one part are
joined, waiting at most 50 ms, so how often the client and the host's
turn observer hear from a turn does not depend on how chatty the provider
is or how its adapter names parts.

## Turn stream

A running turn's response as the host keeps it (`packages/host/src/api/chat/turn-registry.js`):
every byte from the first, under a **turn id** (`x-dream-turn-id`). A client
that reconnects with the bytes it read asks for the rest (`?turn=<id>&from=<n>`,
answered from `x-dream-turn-offset`); the renderer's **turn stream cache**
(`src/components/ide/chat/turn-stream-cache.ts`) puts its copy back in front,
so the AI SDK still replays the turn whole. Without a copy, or for another
turn, the host sends it from the start.

**Following** a turn (`src/components/ide/chat/turn-following.ts`) is this
client reading a running host turn into a chat's session. It follows each
chat once at a time; a request made during a follow runs after it. A stream
lost while its turn still runs is followed again, waiting twice as long each
time up to a ceiling; the wait starts over once bytes arrive. Following
stops when the turn ends, the host is unreachable, or the session is
replaced. A stream still open a few seconds after the host says its turn
ended has stalled: it is dropped, and the chat settles on the saved
transcript as finished. The chat stream's requests go to the host by the Host endpoint's
rule (`fetchFromHost`), like every other request to a host.

## Turn contract

The two things in a turn's stream that are Dream's own rather than the AI
SDK's, agreed by both sides in `packages/protocol/src/agent-turn-contract.js`:
the **approval id** (`<provider>:<toolCallId>`) a tool-approval request
carries, the `ChatMessageMetadata` stamped on the response message, and the
**tool kind** stamped on each tool part.

## Tool kind

What a tool call is, whichever agent made it and whatever it named the
tool: `read`, `write`, `command`, `search`, `list`, `webFetch`, `agent`,
`taskOutput`, `toolSearch`, `mcp`, `orchestration` (these render as **tool chips**), and
`question`, `planMode`, `todo`, `taskCreate`, `taskUpdate` (rendered by the
generic tool call, the question prompt and the todo list). The agent-turn
writer stamps it on every tool part as `toolMetadata.kind`, from the kind an
adapter passes or else from the tool's name; a part saved before kinds were
stamped is classified by name when read. `packages/protocol/src/tool-call.js`
holds the vocabulary, every known tool-name spelling, and the `describe*`
readers that turn a tool's raw input and output into the typed fields its
chip shows (a **tool call** descriptor). A new tool spelling, or a new input
or output shape, is a change to that file alone.

## Session file

A file an agent saved in its own session folder, outside the project, and links
by a path relative to that folder (Grok Build's `images/1.jpg`). Its tool part
reports the absolute path (`describeSessionFile`). A chat link resolves against
the session files known as of its own message
(`src/components/ide/chat/session-files.tsx`), because a later session can reuse
the name, and otherwise against the project.

## Provider

One of the agent CLIs Dream can run a chat through: `openai` (Codex),
`anthropic` (Claude Code), `opencode`, `grok` (Grok Build), `antigravity`
(Google Antigravity). `AiProvider`. Cursor, which became Grok Build, was
removed; what was saved on it loads on Grok.
Each has a record in the **provider registry**
(`packages/host/src/api/providers/registry.js`: readiness, stream, one-shot text,
title model, model and usage fetchers, native fork) built on its row in the
shared **provider capabilities** (`packages/protocol/src/provider-capabilities.js`:
MCP, skill dispatch style, usage limits, how a turn gets browser tools, whether a
session keeps across models and whether its tools are fixed when it starts,
the setting holding its picked models, how its model ids are spelt), which the
renderer reads too. How the renderer shows it is its **provider
presentation** row (`src/components/ide/provider-presentation.tsx`: its
name, its CLI's name, its icon, its settings card's mark, whether that card
groups its models), from which every label, icon and settings card is
drawn. Adding a provider is one row and one record, plus its `AiProvider`
member, its `…SelectedModels` setting and its presentation row.

A record's two reads each follow one sequence, so a provider supplies only
its own steps:

- **Models** (`readProviderModels` in
  `packages/host/src/api/providers/provider-models.js`): is its CLI installed, which
  version, then the list. No models, or a failed read, is an error the model
  picker shows.
- **Usage limits** (`readUsageLimits` in `usage-limits.js`): a live read,
  remembered when it answers; on failure the last good answer, then limits
  the CLI left on disk, then nothing, each with the error.

The usage limits read reaches each Provider's stored login through that
Provider's **credentials module** beside it, the only place its paths and
parsing live: `codex-auth.js` (Codex's `~/.codex/auth.json`),
`claude-auth.js` (`claudeAuth`: Claude Code's keychain entry or
credentials file, and the token refresh on a 401 or 429 that writes the
new tokens back), `grok-auth.js` (`grokAuth`: which credential in the
Grok CLI's `auth.json` to send) and `opencode-auth.js` (`openCodeAuth`:
the OpenCode Go API key). The last three are factories over the file
system, the keychain command, the clock and `fetch`, with an instance over
the real ones.

**Settling the model selection** (`settleModelSelection` in
`packages/protocol/src/model-selection.js`) keeps every open project and its
chats on a model the settings offer, and the defaults on a picked model.
It is pure, and runs on every write of settings (`settleSettings` in
`store/settings-actions.ts`) and on hydration, never in an effect.

## Desktop bridge

`window.dream` (`DesktopApi`): what the renderer asks of the Electron main
process (windows, clipboard, dialogs, notifications, SSH hosts, theme
preferences, the workspace save) and what it is told back. Each **desktop
method** is a row in `packages/desktop-shared/src/desktop-channels.js`: its channel,
and whether it is invoked, sent or subscribed to. The preload builds
`window.dream` from the table, the fixture page builds the same over a
fake, and the main process's **desktop handlers**
(`electron/desktop-handlers.js`, built with Electron's parts passed in)
are registered on it. The theme preferences' rules are
`packages/desktop-shared/src/theme-preferences.js`, shared by the main process, the
preload and the renderer.

## Provider adapter

The translator from one provider's native events to agent-turn calls
(`*-stream.js`). ACP providers share one translator with a smaller
per-provider adapter behind it (`acp-stream.js` with `grok-stream.js`). OpenCode's runs over an **OpenCode server** for its
turn (`packages/host/src/api/providers/opencode-server.js`). That module is the only
place Dream starts one, for one-shot prompts and usage reads too, and the
one rule for whether a saved OpenCode session may be resumed.

An **agent CLI run** (`runAgentCli` in
`packages/host/src/api/providers/agent-cli-run.js`) is one agent CLI process run to
completion: it spawns a provider's resolved launch, writes its stdin, hands
each JSON line of stdout to the caller, keeps the last 64,000 characters of
stderr, words a spawn failure through the provider's message and a non-zero
exit as the stderr tail or "`<X>` CLI exited with code N", and on a timeout
or an aborted signal stops the process tree and rejects. The Codex and
Antigravity one-shot prompts (`generate-text.js`) and the Antigravity
turn run on it; the provider supplies arguments and translation.
Antigravity's prompt input (argv or stdin) and result-status error are in
`antigravity-cli.js`. Long-lived JSON-RPC processes (ACP connection, Codex
app server) and the OpenCode server keep their own process; their turn ends
through its turn lifetime (see Agent turn).

## CLI catalog

What a host knows about the agent CLIs installed on it: whether each
command is there, where, and which version
(`packages/host/src/api/shared/cli-catalog.js`, the host's instance `cliCatalog` in
`cli.js`). One policy for all of it: a CLI that was found is remembered for
5 minutes, one that was not for 30 seconds (so an install shows up soon),
a lookup under way is shared, and `force` looks again. A CLI's upgrade, or
a failure to start it because it is gone, makes the host forget it.
Provider readiness checks and turn launches read it rather than looking
the CLI up, which on Windows is a PowerShell process each time.

## Right-panel navigation

What a project's right panel shows (`ui.rightPanelOpen`,
`ui.rightPanelView`): Git, Files, Browser, Terminal or Stash. It changes
only through the store's `showRightPanelView`, `closeRightPanel` and
`toggleRightPanel` (`store/panel-actions.ts`), whoever asks: the rail, a
shortcut, a chat chip, the browser agent. With `toggle`, a view already
showing (on the same Git tab) closes the panel. Leaving the terminal view
discards terminals nobody typed into; showing it starts one. Whether the
panel is **expanded** over the chats is the workspace's own view state.

## Git history

The commits loaded for one project's HEAD on one host. The shared first page
is a Project resource; `git-panel/git-history.ts` owns its continuation pages,
loading state and cancellation. A refresh replaces the continuation, so late
pages cannot extend a newer history. Paging advances by host rows received,
while visible commits are unique by hash. Search and graph rendering belong
to the view.

## Browser tab

A page open in a project's Browser panel. Each tab owns its transient loading
state and error, including when an agent navigates in the background. The
panel shows the active tab's error. A project's active browser tab is
one of its tabs; its saved browser URL follows that tab, including a blank URL.
Closing the active tab selects its neighbor; closing the final tab leaves a
blank replacement. The panel also closes itself on final-tab close, while an
agent's close command leaves the panel open. An agent opening a URL can reuse
the active blank tab; the panel's Add tab always adds one.

## Browser tools for an Agent turn

How a turn's agent reaches the project's Browser tabs, attached once per
turn by `attachBrowser` (`packages/host/src/api/chat/browser-attach.js`) in
`chat-routes.js` and ended when the turn settles. The Provider's
`browserTools` capability names the mechanism: **in-process** (an MCP server
object handed to the adapter; Claude Code), **project-url** (the browser MCP
endpoint with the project in its URL, among the turn's MCP servers;
OpenCode, Grok), **shared-url** (one endpoint for every turn, for an agent
process whose MCP config is fixed when it starts; Codex) or **none**. A
shared-url call names its turn by the Provider session it carries (Codex's
`_meta.threadId`); one that names none goes to the most recently started
shared-url turn (`resolveSharedBrowserProject`). Adapters only use what they
are given.

## File editor session

A project's open files in the Files panel, held outside React
(`src/components/ide/file-editor-session.ts`): its file tabs (a **preview
tab** the next open replaces, or **pinned** ones), each open text file's
**buffer** (what is on disk and the unsaved **draft**), how each was read,
and a pending reveal for the editor. One per open project, created by the
store as `fileEditorSessions`; panels render its snapshot, so a draft
outlives the panel showing it. Closing a tab forgets the file; a refresh
reads clean files again and keeps drafts. Every way of opening a project
file goes through `openProjectFile`, which turns the path into the
project-relative form once (`project-file-path.ts`).

## Composer draft

The chat composer's text read as a mention-aware document
(`src/components/ide/chat/composer-draft.ts`). A **mention** is a picked
file or folder (a _reference_), a **picked skill** (both encoded as an icon
slot, six spaces, then the name), or a **typed skill** (plain `$name`).
Serializing a draft turns references into `@path` and picked skills into
`$name`, giving `{ text, references, skills }`. The composer, the stash and
Chat submission (for saved prompts, stash runs and feedback) all serialize
through it.

A chat's **live draft** is held outside React by
`src/components/ide/chat/chat-drafts.ts`. It holds the text and its
references together, since a mention's path lives only in its reference, and
where prompt history navigation stands. It outlives the panel that shows it.
A message from outside the composer that the chat did not take is appended to
it, whether or not a panel shows the chat. A send retires the submitted text
and references once confirmed. Messages appended during the send remain, and
a draft the user edited meanwhile is kept whole. The composer edits a draft through
one value, `{ text, references }`, that its owner holds: the chat's draft for
a chat panel, or the stash composer's own. The composer keeps only the token
at the caret.

## Skill catalog

The skills a provider can load for a project, fetched from the project's Host
and cached briefly by provider, Host and path (`provider-skills.ts`). Not to be confused with a skill
_mention_, which is text in a draft. Claude Code's catalog also lists
`.agents/skills` skills it cannot load, marked `readByPath`: a mention points
Claude at the SKILL.md instead. Opting in to _skill links_
(`packages/host/src/api/skills/claude-links.js`) links personal `~/.agents/skills`
into `~/.claude/skills` so Claude loads them natively. Claude's catalog also
holds its installed plugins' skills (`plugin:name`, read from each plugin's
folder) and the skills only its CLI knows (its bundled ones), from the **agent
catalog** (`packages/host/src/api/commands/catalog.js`): one cached read of what a
CLI lists, shared with the command catalog. Grok's Skill catalog is the
skills its CLI lists, and a mention reaches Grok as a `/name` prefix. The
composer's `$` menu offers skills only; a command file Claude's catalog lists
is offered in the `/` menu.
Settings and the Composer observe the selected catalog's skills, errors and
loading state. The renderer's `provider-catalog.ts` tracks freshness for both
Composer catalogs by Host, Provider and Project path. A skill edit invalidates
both affected catalogs on the edited Host. Each menu discovers its catalog
when needed, and Chat submission awaits the current Skill catalog.

## Agent command

A command the provider's agent runs itself (`/goal`, `/compact`, a user's own
command), sent as a message whose first token is `/name` with the rest as its
arguments. Not a skill mention: a mention is `$name` anywhere in the text and
is loaded by the model. A message carries at most one Agent command and is
then not read for skills. The **command catalog**
(`packages/host/src/api/commands/index.js`) is the list a provider offers for a project
on a Host, read from its CLI (Claude's `supportedCommands()`, Grok's
`available_commands_update`, OpenCode's command list; Codex's are the ones
Dream maps to app-server requests), without skills (Claude and Grok list
theirs beside their commands; they are offered as `$` mentions) and without
commands that change what Dream owns (the model, effort, speed,
access, or the chat's title and history) or that only work in the provider's
terminal app.
**Command dispatch** (`packages/host/src/api/chat/command-dispatch.js`) decides on the
host, at turn time, whether the latest user message is one: only a name or
alias in the catalog counts, so `/etc is read-only` stays prose; a skill
Claude or Grok runs when typed as `/name` counts too, though the menu leaves
it out. How the
provider takes it is its `commands` capability: Codex calls app-server
requests (a goal is followed across every turn Codex starts for it, and goals
need persistent threads); Grok's prompt is the bare `/name args`; OpenCode's
command endpoint; Claude a raw message on the Agent SDK's own query
(`claude-command-turn.js`), since the AI SDK provider labels every message. A
command runs in the agent's own session, so one on a chat with earlier
messages whose session is gone is refused. The composer offers the catalog in
a `/` menu only at the start of the draft.

## Route table

Every route a host serves over HTTP, in one shared table
(`packages/protocol/src/host-routes.js`, `HOST_ROUTES`): each row's name, method,
path and `remote`, which says what a paired device needs to call it (a
scope, `public`, or `local` for routes only this machine's own clients may
call). A route's method and path are written there only. The host registers
its handlers by the rows (`registerRoute`), the route policy reads `remote`,
and the route client builds its methods from the rows it calls; other
callers (pairing, the daemon's stop, host verification) read their row too.
`packages/host/src/api/host-routes.test.js` holds the table against both listeners'
registrations. Not routes in it: the remote listener's client files, each
listener's middleware, and the desktop edge's forwarding of every other
`/api/*` path to its host.

## Route client

The renderer's one way to call the main process's JSON routes
(`src/lib/api-client.ts`): one method per route, named in `API_ROUTES`
after its row in the route table, which gives its method and path.
Request types are inferred from the zod schemas the routes validate with,
so the contract lives in the schema files (`packages/host/src/api/**/schemas.js`).
A failed call throws `ApiError` with the server's plain-text reason.
Behind it sit two transports: HTTP to the local API server, and an in-memory
fake (`createFakeApiClient`) that store tests inject through the action
creators' `api` dependency.

## Route handler

The server side of the same seam (`packages/host/src/api/shared/json-route.js`):
parse the JSON body, validate it, run the route, answer with JSON or a
plain-text error whose status comes from a `RouteError` (or the route's
default).

## Shortcut action

Something the user can do from the keyboard (New chat, Toggle terminal…),
listed once in `src/lib/keybindings/actions.ts` with its default **chord**
per platform. A chord is modifiers plus one key, written `Mod+Shift+f`:
`Mod` is Cmd on macOS and Ctrl elsewhere. The user's changes are
**keybinding overrides** (`settings.keybindings`): only the actions they
changed, by action id, with `null` for "no shortcut". Components never read
keys themselves; they say what an action does with `useShortcut`, and one
window listener (`src/components/ide/shortcuts/shortcuts.ts`) runs the
action the pressed chord is bound to. **Reserved shortcuts** are keys the
main process, the OS or text editing take first, so they cannot be bound.
