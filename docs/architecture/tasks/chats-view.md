# Chats as their own view

Agreed with the user (2026-12-03): chats behave like chats, with a fixed
ChatGPT-style sidebar, and a chat becomes a Project only when the user converts
it. Multi-chat goes away. Each chat keeps a chat folder that Dream owns. The
folder goes when the chat is purged and moves to a folder the user picks when
the chat is converted. Each candidate is committed on its own, after an
independent review.

Under the hood a Standalone chat stays a standalone project of kind `chat`
(GLOSSARY.md): agents, terminals and checkpoints need a Project id and folder,
and the new view never shows the Project.

## CV-01: Remove multi-chat

Status: done

Problem and trigger: chats side by side complicate chat folder ownership (a new
standalone chat joined the open standalone project and shared its folder) and
the user has dropped the concept.

Scope: `ProjectUiState` loses `multiChat`, `openChatIds` and
`chatColumnWidths`; the codec drops them from saved state on load. The store
loses `addChatBeside`, `toggleProjectMultiChatMode`, `closeChatColumn`,
`reorderChatColumns` and `setChatColumnWidths`, and the `toggleSideBySide`
shortcut goes. `WorkspaceChatStack` shows the active chat and keeps recent
chats mounted, hidden. A branched chat is shown alone. New chat (button and
shortcut) in a standalone project always starts a standalone chat with its own
folder. Feedback, stash and diff targets use the active chat; their "new chat"
option still adds the chat to the same Project, because the feedback refers to
files in that folder (review finding, kept deliberately). Settings counts only
current shortcuts as customized, so a saved override for the retired shortcut
does not enable Reset all.

Completion criteria:

- No multi-chat state, action, shortcut, control or locale string remains.
- Saved state with the old fields loads; the active chat is kept.
- typecheck, lint and tests pass.

Validation: `pnpm check` passes (264 test files; one existing lint warning
in an untouched file). Reviewed by GPT-6.2 Sol: fixed the chat panel remount on
switching (the hidden and shown branches had different trees), added a legacy
state test, removed a dead CSS rule and stale comments.

Remaining/deferred: none yet.

## CV-02: A purged chat takes its folder with it

Status: done

Problem and trigger: the host sweep removes only empty unlisted chat folders, so
every purged chat that wrote a file leaves its folder behind for good.

Scope: when a catalog change removes a standalone project of kind `chat`, the
host removes its chat folder, files included, after checking that the path is a
real folder directly under the chat folder root with this host's owner tag
(`removeChatFolders`; `applyCatalogChanges` reports `removedChatFolders`).
Bot homes are untouched. The sweep keeps its rule for folders it finds without
a removal (it never deletes files it cannot attribute to a purge). Permanent
delete in Settings asks first when it will remove a chat folder.

Completion criteria:

- Purging a standalone chat's last chat removes its folder, files included.
- A path outside the root, another host's folder, a symlink or an ordinary
  Project folder is never removed.
- Host tests cover each case; typecheck, lint and tests pass.

Validation: `pnpm check` passes. Host tests: removal with files, refusal of
a Project folder, another database's folder, an untagged folder, a nested
folder, the root, a path outside it, a junction and a folder a Project still
names; catalog tests for which removed Projects report a folder (legacy rows
without a kind, a Project keeping an unpurged chat, a path changed in the same
change); store test that purge skips a running chat; workspace test for
`standaloneProjectsEmptiedBy`. Reviewed by GPT-6.2 Sol; fixed: containment
compares real paths, not normalized keys; the folder is read before the change
writes and only when every chat of the Project goes; a folder a Project still
names is kept; legacy kind-less rows count; running chats are not purged; the
confirmation says the whole folder goes; the name rule matches creation.

Remaining/deferred: a folder whose removal fails (a file held open on
Windows, or the host stopping mid-removal) is left behind and not retried; the
sweep leaves it because it is not empty. Removal is not reserved by moving the
folder to a quarantine first (review suggestion, judged out of proportion: a
removed Project's path is re-checked against the catalog just before removal).
Terminals of the purged Project are stopped by the renderer without waiting
before the host removes the folder.

## CV-03: Busy chats keep running in the background

Status: done

Problem and trigger: showing another standalone chat closes the open one, and
closing a Project stops its terminals. A sidebar makes switching constant.

Scope: showing a standalone chat closes the other open standalone chat projects
that are idle (no running or approval-waiting turn, no terminal session). Busy
ones stay open, unshown. The Chats tab and the shortcuts' tab order stand for
the shown standalone chat: the active Project when it is one, else the most
recently used open one. Startup keeps one open per kind as before.

Completion criteria:

- Switching chats leaves a busy chat's Project open, with its terminals.
- An idle chat's Project closes on the next switch.
- Workspace document tests cover both; typecheck, lint and tests pass.

Validation: `pnpm check` passes. Workspace test: `keepOpen` leaves a busy
project open and the next switch closes it once idle. Store test: a chat with a
terminal stays open across a switch, an idle one closes and has its terminals
stopped, and the Chats tab stands for the active or last-used one. Closing the
Chats tab closes every open standalone chat. Reviewed by GPT-6.2 Sol; fixed:
`openProject` had its own close rule that ignored `keepOpen` when showing an
existing chat; a background chat's completion dot was hidden while the Chats
tab was active; an exited shell kept a chat busy; startup and closing the shown
chat now pick the most recently used standalone chat (instants compared, later
in the list on a tie). Regression tests added for each.

Remaining/deferred: none yet.

## CV-04: The Chats view

Status: done, except the running-app inspection (below)

Problem and trigger: standalone chats render in the Project layout (side nav,
history panel, Git rail). The user wants a chat interface of its own.

Scope: the shell mounts the Chats sidebar (`chats/chats-sidebar.tsx`) at the
left while a standalone chat is on screen, and offsets standalone chat
workspaces by its width; it stays mounted, hidden, while a Project is shown.
The sidebar lists every Host's standalone chats under date headings (pinned
first, then Today, Yesterday, Previous 7 days, Previous 30 days, Older:
`chatDateGroup`, local calendar days), with search, New chat (on the shown
chat's Host, or this machine when that Host is away; other connected Hosts
in a menu), running, waiting and finished states, and a menu per chat:
rename, pin, turn into project, archive. A standalone chat's workspace has no
side nav, history popover or Git; its right rail appears once the chat
folder holds a file, a terminal, browser tab or stash exists, or the panel is
open. A standalone project's Git requests and saved Git view show its files.
`ProjectSidebar` now serves only Projects and Bots; the status indicator is
shared (`ChatStatusIndicator`).

Completion criteria:

- The Chats tab shows the sidebar and the chat; ordinary Projects and Bots are
  unchanged.
- Selecting, creating, renaming, pinning and deleting chats work from the
  sidebar.
- Inspected in the running app in light and dark themes.

Validation: `pnpm check` passes (265 test files). New tests: date grouping
(calendar days, pinned, fallback to creation time, future times), history
headings, and a standalone project's Git request showing its files. Reviewed
by GPT-6.2 Sol; fixed: the side panel shortcut opened a Git view in a chat;
Files and find-in-files shortcuts opened an empty chat folder; a failed file
read hid the rail until something changed (the last answer is kept, and files
are re-read on Host reconnect and, for chats, on window return); date sections
were keyed by their first chat, so activity remounted focused rows; the
sidebar's menus and rename dialog outlived it under Settings; New chat used a
disconnected Host; two Vietnamese labels; an unused locale key.

Remaining/deferred: no development session was running and none may be
started from here, so the light and dark inspection in the running app is
still owed. Declined from review: a chat appears in the sidebar after its
first message, as before (an empty draft has nothing to rename or archive).
Deferred: selecting a remote chat waits for its Host, and archiving the chat
or selecting another meanwhile does not cancel that selection (existing
`revealChat` behavior); a web client window narrower than about 1,100 px
clips the chat when the right panel is open (the desktop window's minimum
width is 1,180 px).

## CV-05: Converting a chat moves its folder

Status: proposed

Problem and trigger: promoting a chat leaves the Project inside `~/.dream/chats`,
so a Project the user owns lives in the app's folder.

Scope: Convert to project asks for a destination folder on the chat's Host,
moves the chat folder there (a rename, or copy and remove across devices), then
re-points the Project and opens it as an ordinary Project. Refused while a turn
runs or when the destination exists.

Completion criteria:

- After conversion the folder is at the chosen path and no longer under the
  chat folder root; the chats stay in the Project.
- Failure leaves the chat and its folder as they were.
- typecheck, lint and tests pass.

Validation: pending.

Remaining/deferred: none yet.

Recovery: docs/architecture/tasks/chats-view.md, CV-01..CV-05, proposed. The
user asked for one commit per candidate, each reviewed first by GPT-6.2 Sol
(openai `gpt-6.2-sol`) as a subagent, with fixes at our discretion.
