# Dream workspaces, starting with Bots

Status: AW-01, AW-02 and AW-03 (Imagine) implemented, 2026-12-29. AW-04
(Schedules) implemented in the working tree, 2026-12-31. Live verification is
pending.

The user chose a **Bots view** with separate history and shared files for
each bot. A bot can have a prompt or just model presets.

## What makes a workspace

Start with what the user wants to work on. **A view decides what is on
screen. A Project holds the work. A Chat is a conversation about that work.**
The same Host runs the agent in every case.

In the UI, Chats, Imagine, Code and Bots are workspaces. In code, keep the
[glossary](../../../GLOSSARY.md) terms. The desktop already calls its saved
collection of Projects and layouts the workspace. Keep that one document.

| View | What you open | What stays on screen while you work |
| --- | --- | --- |
| Chats | A conversation | Transcript and composer |
| Code | A repository or folder | Editor, files, Git, terminal and chat |
| Bots | A named prompt and model defaults | Bot list, selected bot's history and chat |
| Imagine | An image collection | Gallery, selected image and chat |
| Story planning | A story | Outline, scene or character notes and chat |
| Animation studio | A production | Timeline, preview, assets and chat |

The last two are examples. A view can give most of the window to the
work itself. Dragging a scene in an outline should save the outline directly.
“Rewrite this scene” sends a normal message with the selected scene as a
reference. Both actions update the same underlying file. The user can close
the chat panel and still see the work. Files hold durable outputs, chat
history explains how they got there, and the desktop remembers the layout.

Add a view when the user needs a different way to see or manipulate the
work. A new writing style or faster model only needs another bot.

## The first experience

The results, sidebar and create page described here were replaced by
[AW-05](#aw-05-results-first).

Add **Bots** between **Chats** and **Code** in the existing switcher. When
there are no bots, selecting Bots opens **Create bot** over the current
view. Cancel leaves the user where they were. Otherwise return to the last
bot and chat.

The form has **Name**, **Prompt** (optional) and the existing **Model**
picker with supported speed and reasoning controls. Start with the current
Host selection. Save opens an empty composer. Nothing runs until the user
sends a message.

- **Editor** with “Keep my voice. Suggest one cut and explain why.” A new
  chat can start with a paragraph, without pasting the instructions again.
- **Quick** with a fast model and a blank prompt. Sending that paragraph
  works exactly like an ordinary chat on that model.

Use one sidebar. Keep the selected bot's chats immediately below its name,
and collapse the other bots to one row each. Keep **New bot** and **New
chat** distinct. The main area uses Dream's chat panel. Put **Edit bot** in
the bot menu. Files open from the chat, as described below. No setup tabs,
special transcript, or permanent inspector.

Make the boundary visible above an empty composer, for example “Chats with
Editor share files. Each starts with a fresh conversation.” The agent can
read those files with its usual permissions. A separate folder gives the
bot a working directory, without promising filesystem isolation.

### Files in a bot's chat

Decided 2026-12-31, in place of the existing Files panel: a workspace handles
files in its own way, as Imagine does. Bots has no Files, terminal, browser
or stash (`panels` in `packages/desktop-shared/src/views.js`). A reply ends
with a card for each file it made, and a card or a linked file opens in a
read-only viewer beside the chat: Markdown as it reads, images as pictures,
other text as text. The bot's menu shows its folder.

A bot's agent gets no Dream browser tools, as in a collection, since nothing
on screen can hold a page. Its provider's own web tools still work.

Next: a Files page for each bot, then browsing shown in the chat.

### What changes when you edit a bot

Show “Changes apply to new chats” in the editor. The bot name changes
everywhere. Each new chat copies the prompt and model defaults. The user
can change models in that chat without editing the bot. Unsent drafts
refresh their prompt and inherited defaults on edit. A first send freezes
the prompt, including a blank one. An existing chat
can show its actual prompt from the chat menu, even after the bot changes.
Branching within a bot keeps the source chat's prompt, including a blank one.

For example, change Editor's prompt from “Suggest one cut” to “Translate to
French.” The old chat and its branches keep editing. New chat translates.
Both can still use the same manuscript. There is no prompt version picker.

Deleting a chat leaves the bot and files in place, even for the last chat.
Deleting the bot is a separate, confirmed action that identifies its chats
and shared folder. Show the consequences before removing anything. Refuse
while work is queued, running or waiting for approval, or a shell is live.

## Build in this order

### AW-01: Give a Chat an optional prompt

Status: implemented, awaiting live provider verification.

Problem and trigger: a saved prompt sends a user message. A bot needs
standing instructions that survive provider changes and session loss.

Scope: add optional `Project.defaultChatPrompt` and `Chat.chatPrompt` in
`packages/protocol/src/catalog-entries.js` and the desktop codec. Persist
them in existing catalog metadata alongside model choices. The Host needs
to understand these fields, so keep opaque App data for view-only values.
Leave saved prompts and the Hub's `runs.start` message field `prompt` alone.

- Copy defaults in `createChatConfig`, covering desktop drafts, Hub chat
  creation and the new-chat path in `hub-runs.js`. Copy the source value in
  `chat-branching.ts` for a same-bot branch. Never fall back to today's
  Project prompt when reading an existing chat. A missing or whitespace-only
  prompt adds nothing. Clearing a default must survive metadata merging.
- Resolve the Chat's prompt in the Host's `api/chat/run-config.js`. Capture
  it with the queued request, including an explicit empty value. Preserve it
  through the second resolution in `chat-routes.js` and through retry. Clear
  the inherited prompt when `delegation-store.js` copies a parent request
  into a child task. The child gets its own task instructions.
- Pass it as user-authored context through `api/chat/turn-prompt.js` for each
  ordinary turn. Keep provider instructions intact. Include it once in the
  outgoing context on resume, handoff, fork or reconstruction. Keep it out
  of transcript messages, title generation and command or skill detection.
  Preserve native slash-command dispatch. Budget for the prompt and latest
  request together. Reject an oversized prompt visibly before saving or
  sending it if it cannot fit.

Completion criteria:

- Compare outgoing context on Codex, Claude Code, OpenCode, Grok and
  Antigravity, including structured messages and text. Check first send,
  resume, provider switch, lost session, branch and queued retry after edit.
  Verify the blank case matches an ordinary chat.
- Verify desktop and Hub creation agree. Older records load unchanged.
  Check protocol compatibility and prevent a desktop from silently sending
  a prompted chat through a Host that lacks prompt support.
- A prompt cannot change permissions, enable tools or bypass approvals.
  Chat and Code without a prompt keep their current behavior.

Validation: the existing catalog, run configuration, turn prompt, provider
and protocol checks passed. A local check of the catalog round trip and
turn construction found one copy of the original prompt on resume and
reconstruction, the edited prompt in a fresh chat and no added context
for a blank prompt. The Host checks the expected prompt at enqueue time
to catch a concurrent edit. Live provider comparisons remain open.

### AW-02: Bring back Bots as a view

Status: implemented, awaiting live desktop verification. Depends on AW-01.

Problem and trigger: the desktop assumes every visible Project is a chat
or a folder. The Host already accepts custom kinds and manages their folders.

Scope: use one Project of client kind `dream.bot` per bot. Its id is the bot
id. Use its name, managed folder, `useProjectModel`, provider, model, speed,
effort and default chat prompt. Use standard Chat rows and activity. The
Host has no bot-specific routes, tables, tools or background service.

Folder layout (2026-12-29): keep `dream.bot` as the catalog kind and use
`~/.dream/bots/` for its shared folders. Other client kinds default to
`~/.dream/projects/<kind>/`. Before resuming runs, the Host moves cataloged
folders from `projects/dream.bot/` when their owner and Project id match.
Locked folders and name conflicts keep their old paths for a later retry.
The Host does not import folders from the retired Bots feature.

1. Start the view work in [HUB-09](host-hub.md#hub-09-view-and-panel-registries)
   with the three actual views. Keep the supported kinds in desktop-shared
   so `persisted-projects.js`, catalog load and the socket's
   `SHOWN_PROJECT_KINDS` agree. Preserve the kind during decoding. Leave the
   Host's built-in kinds and default client list unchanged.
2. Associate each kind with its switcher entry, activation, activity,
   sidebar, main area and available panels. Let the active Project select
   the view. Pass the kind through `showStandaloneProject` so opening a bot
   leaves Chats open. Use the existing last-used and busy Project behavior. Keep
   Git and folder tabs in Code. Keep the one-chat layout for Bots. Extract
   common chat UI where needed instead of copying the Code workspace.
3. Expose the existing `createKindFolder` route in the typed response map
   and desktop route client. Save the Project with its first draft
   through the catalog. Wait for persistence before first send. Surface
   failures, preserve form input and reconcile uncertain saves by id before
   retrying. Use normal Project removal and Host-owned folder cleanup.
4. Refresh the reusable draft's prompt and defaults when the bot changes.
   Preserve typed text, attachments and explicit model choices. Once a send
   is pending or accepted, freeze that chat's prompt. Never refresh a branch
   from the bot defaults. Apply the same rules on reopen.

Completion criteria:

- Create Editor and Quick as described above. Send, switch while busy,
  return via activity or search, edit, branch, reopen and restart. Show
  only that bot's history. A file written in one chat is available to its
  sibling. Another bot starts in a different folder.
- Check failed create, failed edit, unavailable model, last-chat removal,
  busy deletion and confirmed deletion. An unrelated Project and folder
  survive. An older client that asks for Chats and Code leaves bots alone.
- Check Chats and Code navigation, drafts, panels and running turns in both
  themes. Follow [one Host per desktop](../../desktop-connections.md) for
  Local and External. Keep each desktop's selection and layout local.

Validation: existing workspace, navigation and catalog-kind checks passed.
An isolated Host catalog migration preserved the prompt and a sample file.
New bots used `bots/` and a third-party kind kept its `projects/<kind>/` root.
The production renderer built and `pnpm check:renderer` passed in both
themes. These checks do not exercise the new Bots flow. There was no
running renderer for this checkout at verification time. The live scenarios
above remain open for Local and External desktops.

## AW-03: Imagine

Status: implemented in the working tree, 2026-12-29.

Problem: not every model can create images, and an image made in an
ordinary chat ends up wherever its agent keeps it.

Decisions:

- A **collection** is a folder of images, a Project of kind `dream.image`
  under `~/.dream/images`, and its chats share it. Open collections have
  their own tabs in Imagine. Collection actions belong to the tab.
  Imagine shares Code's new chat, split columns and popout history,
  with the folder's images beside the chats and no permanent sidebar.
  The verb is **Create**.
- Collection tabs keep their order across switches and restarts. Closing
  the last tab shows the searchable library with recent collections and
  image previews. Closing keeps images and chats. Creating and reopening
  add tabs. Chats and Bots keep their existing selection behavior.
- Shape and number are said in the message. A separate image composer, a
  gallery grouped by request and a switch between images and conversation
  were built first and dropped: they hid the chat that does the work.
- An image in the chat opens beside it. **Use in chat** mentions the file.
- **Edit** shows the image large with a box for the change, its versions and
  what was asked for each. The box sends an ordinary message to the chat
  beside it, so the chat still shows the work. Any version can be continued
  from. Only a change asked for in the box makes a version: one asked for in
  the chat makes an image of its own.
- The model picker offers only models whose provider's agent can create
  images. Creating is that agent's tool, so there is no image model to pick.
- No Files, Git, terminal, browser or stash (`panels` in
  `packages/desktop-shared/src/views.js`). The agent gets no browser tools,
  except from Codex's shared process, where a call is refused.

| Provider | Creates images | How an image reaches the folder |
| --- | --- | --- |
| Codex | Yes, unless its account reports otherwise | Copied from the path its item reports |
| Grok | Yes | Copied from its image tool's output |
| Antigravity | Yes | The agent saves it there; found when the turn ends |
| Claude Code, OpenCode | No | |

This needed changes to the Host (kind folder, collector, instructions), the
Protocol (tool kind, capability, file order), the shell's sidebar and the
transcript. HUB-12's claim that a new view needs none of these does not hold
for work the Host has to do during a turn.

Validation: lint, type checking and the Protocol lock pass. The full test run
passes but for `electron/preload.test.js` (see Recovery). `pnpm
check:renderer` shows a chat beside its images in both themes, opens one from
the chat and sends it back in a message. One real Codex turn, run through the Host's
adapter without the app, saved its image in the folder and reported it. Grok
and Antigravity were tried through their CLIs with these instructions; their
adapters are covered by tests on the output seen there.

Collection tab validation (2027-01-01) passed `pnpm check` with OpenSSL on
the path. In an isolated renderer, 12 sample collections and a Code project
exercised the library, search, opening with Enter, reordering, closing the
last collection and reopening. Encoding, decoding and restoring that state
preserved the library selection and tab order. The window used sample
images in both themes. A restart of the user's desktop was not attempted.

The shared chat layout passed the renderer checks in both themes. In an
isolated window, the tab menu opened the selected collection's editor,
history opened an existing chat beside the first, and using a gallery
image put its mention in the focused column. The split survived a workspace
round trip with populated chats. The full suite passed with a 30-second
timeout after the package boundary scan exceeded its default five seconds.

Remaining:

- Live checks in the app: create and edit (does the agent change the version
  shown, and keep the rest?) with Codex, Grok and Antigravity;
  two chats creating at once; quota and sign-in failures; stop;
  delete a collection; an older Host and an External Host.

Deferred: see [Imagine in the backlog](../backlog.md#imagine).

## AW-04: Schedules

Status: implemented in the working tree, 2026-12-31.

Problem: a bot only works while someone sends it a message. The removed Bots
feature kept one long chat per bot and let the agent set its own schedules.

Decisions, all the user's:

- Each time starts a **new chat**. Chats are disposable, and one long chat is
  hard to search.
- Only the user makes schedules, in a dialog with its own draft. (The panel
  that listed them was replaced by the bot's page, AW-05.)
- Nothing is deleted, archived or hidden automatically. A one-off schedule
  stays, marked Done, and deleting a schedule leaves its chats.
- A time is passed over only while the schedule's last chat is still going or
  waiting on the user, and the schedule and its next chat say so. A missed
  time starts one chat when the Host is back, and that chat says so.
- Scheduled runs always use full access, with no permission selector or warning.
- An active schedule keeps the Host from its idle shutdown.
- Only bots have schedules. The user picks the time; reading it from the prompt
  comes later.

The Host keeps schedules in their own table (migration 0024) and answers each
change with the bot's whole list. The desktop shows none of this on a Host
without the `schedules` capability.

Validation: lint, type checking and the Protocol lock pass. Host tests cover
new, late, skipped, one-off, paused, edited and deleted schedules, and unread
marks. `pnpm check:renderer` makes, edits, pauses and deletes one through the
form and sidebar in both themes, with the Host's answers in memory. A real Host
with no window and an 8-second idle timeout stayed up 18 seconds for a one-off
schedule, started its chat on time with Claude Code, marked the reply unread
and then shut down.

Remaining, live: using it in the app; a time missed while the Host was down; an
approval that waits; an older Host and an External Host. Deferred: see
[Bots in the backlog](../backlog.md#bots).

## AW-05: Results first

Status: implemented in the working tree, 2027-01-01.

Problem: Bots opened on a chat, which made a bot look like a saved prompt.
Its schedules, the part nothing else in Dream does, were behind a clock icon.

Decisions, the user's after trying a prototype of three layouts:

- Bots opens on every bot's results by day, with the next few scheduled
  chats above them. The sidebar lists each bot with when it works next.
- Choosing a bot shows only its results, under its schedules with **Run now**.
- A result opens as an ordinary chat, with the way back and **Next unread**.
- **Create bot** is a page that starts from a ready-made job and includes its
  schedule. A bot can still work only when asked.
- Scheduling stays in Bots, not in the composer.

The results are the view with no Project selected, as the library is in
Imagine. The Host is unchanged. Opening one of a bot's chats no longer marks
the bot's other chats as read, and deleting a bot returns to the results.

Validation: lint, type checking and unit tests pass. `pnpm check:renderer`
opens results, moves through unread ones, and makes, runs, edits, pauses and
deletes a schedule and makes two bots in both themes, with the Host's answers
in memory. Layout reviewed in the real shell with sample data. Remaining,
live: using it in the app with a real Host.

Deferred: see [Bots in the backlog](../backlog.md#bots).

## After Imagine

Remaining/deferred: AW-01 and AW-02 are the proposed first release. The
broader panel registry, SDK and package split remain in HUB-09 through
HUB-11. No plugin loader, workspace builder, inbox, automatic
memory, persona files or legacy bot import. Migration 0021 removed the old
bot records. This plan creates new bots.

## Recovery

Task: docs/architecture/tasks/agent-workspaces.md, AW-01 to AW-04. The
validation below is for AW-01 and AW-02; AW-03 and AW-04 have their own above.
Status: implemented in the working tree. Opus 5.6 and Gemini Neon reviewed
the changes. Follow-up fixes cover first-send races, draft restoration,
navigation with unsaved files and deletion with queued work.
Remaining: verify the provider and desktop scenarios above against a Host
advertising `chat-prompts`, including the older Host compatibility check.
Validation: `pnpm check` passed lint and type checking. 2,174 tests passed
and 10 were skipped. The only failing suite was `electron/preload.test.js`.
The unchanged preload guard requires a main frame during module import.
