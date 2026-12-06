# Agent commands

Running an agent CLI's own slash commands (`/goal`, `/compact`, `/review`,
user-defined commands) from a Dream chat.

Status of the whole document: implementing.

Agreed scope (user, 2026-12-01): implement CMD-01 to CMD-05 as written, with
these decisions taken after CMD-01:

- Codex threads are started persistent again (`ephemeral: false`), so `/goal`
  works in any Codex chat. They appear in Codex's own history; that is
  accepted. Sessions saved as ephemeral fall back to reconstruction as today.
- Claude command turns call the Agent SDK's `query()` directly, beside the AI
  SDK provider path, with their own translation to the agent-turn writer.
- A message that is not resumable (its provider session is gone and the chat
  has earlier messages) and is an Agent command fails with a reason.

## Background (verified 2026-12-01)

Today the only slash-style path is the skill dispatch
(`electron/api/chat/skill-dispatch.js`): a `$name` mention that matches the
provider's Skill catalog is rewritten per provider. A typed `/goal` goes out
as plain text and no provider treats it as a command.

What each provider's protocol offers, read from the installed packages and
CLIs:

| Provider | Listing commands | Running one | Evidence |
| --- | --- | --- | --- |
| Codex (`codex-cli 0.172.0`) | none (slash commands are the terminal UI's) | dedicated app-server methods: `thread/goal/set`, `thread/goal/get`, `thread/goal/clear`, `thread/compact/start`, `review/start`; notifications `thread/goal/updated`, `thread/goal/cleared` | `codex app-server generate-ts` |
| Claude (`claude-agent-sdk 0.3.283`, `ai-sdk-provider-claude-code 4.3.3`) | `Query.supportedCommands()` (`SlashCommand`: name, description, argumentHint, aliases, builtin); `slash_commands` and `terminal_slash_commands` on the init message | a prompt that starts with `/name`. The AI SDK provider prefixes every user message with `Human: ` (dist `index.js:319`), so it cannot be sent today. The provider exposes `onQueryCreated` and `onStreamStart(injector)` | package sources |
| OpenCode (`@opencode-ai/sdk 1.17.11`) | `client.command.list()` (`Command`: name, description, agent, model, template) | `client.session.command({ command, arguments, agent, model })` | SDK types |
| Grok (ACP) | `available_commands_update` session update, which `acp-stream.js` ignores today | `/name` at the start of the `session/prompt` text. The ACP prompt is labelled today, so the slash is not first | `acp-stream.js:201-224` |
| Antigravity | none known | `/name` prefix; the CLI is started with `--disable-slash-commands` unless a skill is dispatched | `antigravity-stream.js:119` |

Two consequences shape the plan:

- There is no single mechanism. Codex's `/goal` is a thread method, not a
  prompt; Claude's is a prompt the provider must see raw; OpenCode has its own
  endpoint.
- `/goal` itself exists only on Codex and Claude. OpenCode and Grok get
  whatever their own lists hold.

## Proposed vocabulary (for GLOSSARY.md when CMD-02 lands)

An **Agent command** is a command the provider's agent runs itself, invoked
by a message whose first token is `/name`, with the rest of the message as its
arguments. Not a skill mention: a mention is `$name` anywhere in the text,
several per message, and is loaded by the model. A message carries at most one
Agent command. The **command catalog** is the list of Agent commands a
provider offers for a project on a Host. **Command dispatch** decides, on the
host just before the turn, whether the latest user message is an Agent command
and how the provider takes it.

## CMD-01: Establish the three unknowns

Status: done

Problem and trigger: three facts decide the design of CMD-02, CMD-04 and
CMD-05 and cannot be read from types.

Scope: throwaway scripts under the scratch location the development tools
guide names; no product code. Record each answer in this document.

1. Codex goal semantics. After `thread/goal/set` with an objective on an idle
   thread: does Codex start a turn by itself, or does Dream call `turn/start`?
   What arrives (`turn/started`, `thread/goal/updated`, items)? Does an active
   goal start further turns after `turn/completed`, and what stops it
   (`turn/interrupt`, `status: "paused"`, `thread/goal/clear`)? Which
   `ThreadGoalMutationOrigin` must a user-initiated set carry?
2. Claude raw slash. With `streamingInput: "auto"` and `canUseTool` set (so
   streaming input is on): does a user message whose text is exactly
   `/compact` or `/goal <text>`, without the `Human: ` prefix, run the
   command? Can it be sent through the provider (`onStreamStart` injector, or
   an `sdkOptions` override), or only by calling the Agent SDK's `query()`
   directly? What does a command that makes no model call (`/cost`) stream
   back?
3. Grok. Which commands `available_commands_update` advertises, when it is
   sent (after `session/new`, after `session/load`), and whether `/name` as
   the first characters of an unlabelled prompt runs.

Completion criteria:

- Each question has a recorded answer with the CLI version and the observed
  event sequence.
- If Claude cannot take a raw slash through the provider, CMD-05's scope is
  rewritten here before anyone starts it.

Validation: the scripts' output, pasted here in summary.

Status: done (2026-12-01). Scripts in the `pnpm scratch agent-commands`
directory. Note for anyone repeating them from Git Bash: set
`MSYS_NO_PATHCONV=1`, or an argument `/context` arrives as
`C:/Program Files/Git/context`.

Findings:

1. Codex (`codex-cli 0.172.0`, feature `goals` stable):
   - `thread/goal/set {threadId, origin: "user", objective}` on an idle
     thread returns the goal (`status: "active"`) and Codex **starts a turn
     itself** (`turn/started` about 0.2 s later). Dream does not call
     `turn/start`.
   - While the goal is `active`, Codex starts the next turn itself after each
     `turn/completed` (observed: two root turns, then `status: "complete"`
     and `thread/status/changed` to `idle`). Each turn carries
     `thread/goal/updated` with `tokensUsed` and `timeUsedSeconds`.
   - The goal ends `complete` (the model decides), `budgetLimited` (a
     `tokenBudget` below the system prompt's size ends it after one turn),
     or `blocked` (a turn error, e.g. an unsupported model).
   - `turn/interrupt` ends the running turn (`status: "interrupted"`); the
     goal stays `active` but no next turn started within 9 s.
     `thread/goal/set {status: "paused"}` pauses it explicitly.
   - **Ephemeral threads refuse goals**: `ephemeral thread does not support
     goals` on get, set and clear. Dream starts every Codex thread with
     `ephemeral: true` (since `b65a0666`, 2026-08-26). Forking an ephemeral
     thread into a persistent one fails (`no rollout found for thread id`),
     so a goal needs a thread that was persistent from its start.
2. Claude (`claude-agent-sdk 0.3.283`, Claude Code 2.1.334):
   - `supportedCommands()` lists 248 entries for this machine, including
     built-ins `goal` ("Set a goal — keep working until the condition is
     met"), `compact`, `context`. `terminal_slash_commands` was
     `["doctor","color","focus","reload-plugins"]`.
   - A streaming-input user message whose text is exactly `/context` runs
     the command: one synthetic assistant message (`model: "<synthetic>"`),
     no model call, then the result. Same with content as a string.
   - `/goal <condition>` answers "Goal set: …" (synthetic), then the model
     works; the goal check runs as a Stop hook that injects a user message
     ("Stop hook feedback: …") and the model continues, all inside **one**
     query and one `result`. So it is one Agent turn.
   - The AI SDK provider prefixes every user message with `Human: ` (dist
     `index.js:319`) and has no option to skip it; `onStreamStart`'s injector
     sends raw text, but only after the prefixed first message. Sending a raw
     command needs a change to the provider.
3. Grok (`grok 1.0.97`):
   - `available_commands_update` arrives during `session/new`, before its
     response, sent twice; 144 entries `{name, description, input: {hint} |
     null}`, built-ins first (`compact`, `context`, `goal(<objective>
     [--budget <tokens>] | status | pause | resume | clear)`, `loop`, …),
     then skills.
   - A bare `/goal status` prompt runs it and replies through
     `agent_message_chunk` ("No goal is currently set…"). `/context` runs
     (29 ms, 0 tokens) and streams nothing: its output is the TUI's.
   - `/goal <objective>` runs entirely inside the `session/prompt` call: a
     planner sub-prompt (shown as `user_message_chunk`, which Dream must not
     render as the user's), `goal_updated` updates, then the reply. One
     Agent turn.

## CMD-02: Command dispatch on the host, with Codex `/goal`

Status: see the status after Validation below

Problem and trigger: a message starting with `/goal` reaches Codex as prose.

Scope:

- `packages/protocol/src/provider-capabilities.js`: a `commands` field beside
  `skills`, `null` or a dispatch style: `"method"` (Codex: a fixed table of
  commands mapped to protocol methods), `"session-command"` (OpenCode),
  `"prompt"` (Grok, Claude: the bare `/name args` is the prompt). Antigravity
  is `null`.
- New `electron/api/chat/command-dispatch.js`, the sibling of
  `skill-dispatch.js`: `planCommandDispatch({ provider, commands, text })`
  returns `null` or `{ name, arguments }`. A message is a command only when
  its first token is `/name` and `name` is in the provider's catalog, so
  `/usr/bin/x is broken` stays prose. Never throws; a catalog failure sends
  the text as prose, as skill lookup does.
- `chat-routes.js` resolves it next to `resolveSkillDispatch` and passes
  `agentCommand` to `provider.stream`. A message that is an Agent command
  skips skill dispatch.
- Turn prompt (`turn-prompt.js`): for `"prompt"` providers a command turn
  sends only `/name args`: no label, references, handoff or transcript. A
  command needs the provider's own session, so when the turn would have been
  reconstructed from history (session gone, more than one message) it fails
  with a reason instead of sending a command to an agent that has no context.
  A first message in a new chat is allowed.
- Codex (`codex-app-server.js`, new `codex-commands.js` holding the table):
  `/goal <objective>` sets the goal, `/goal` with no arguments reports it
  (`thread/goal/get`), `/goal clear|pause|resume` change it; exact shape per
  CMD-01. `thread/goal/updated` and `thread/goal/cleared` are translated to
  agent-turn calls so the transcript shows what happened.
- GLOSSARY.md: the vocabulary above.

Excluded: any composer change (typed text already reaches the host), a
persistent goal indicator in the chat header, `/compact` and `/review` for
Codex (same table, added in CMD-04).

Completion criteria:

- In a Codex chat, sending `/goal <text>` sets the thread goal and the turn
  runs as CMD-01 found; `/goal clear` clears it; both are visible in the
  transcript and survive a reload.
- Stop during a goal-driven turn ends it and leaves no goal running turns
  nobody observes (pause or clear, per CMD-01).
- `/unknown text` and `/path/like/this` are sent as prose on every provider.
- A command on a chat whose Codex thread cannot be resumed fails with a
  readable reason.
- Queued runs: a queued `/goal` message dispatches as a command when its turn
  starts (dispatch is resolved on the host at turn time, like skills).
- Unit tests for `planCommandDispatch` and the turn-prompt rule; an adapter
  test over the Codex replay fixtures for the goal notifications. Route tests
  with a fake provider do not establish adapter wiring (CODING_STANDARDS.md),
  so one manual run against the real CLI is recorded here.

Validation: `pnpm check`; the manual Codex run.

Status: done (2026-12-01), apart from the reload check in the app.

Scope as built (changes from the text above):

- Claude's capability is `"sdk"`, not `"prompt"`: its command turn runs on
  the Agent SDK's own query (CMD-05).
- The session rule lives in `commandSessionError` (command-dispatch.js), not
  turn-prompt.js: the route refuses with 409 before the turn starts (and
  before its checkpoint), and each adapter checks again after its own resume
  attempt, since a resume can still fail there.
- Codex threads are started and forked with `ephemeral: false` (the agreed
  decision). A native fork tries persistent first and falls back to an
  ephemeral fork, so chats saved before the change can still branch.
- Goal notifications are not translated one by one: the goal turn writes the
  goal's final state (`describeGoal`) as a closing note. Codex runs the
  goal's turns itself; the Agent turn follows every one of them, ends when the
  goal leaves `active`, and waits 5 s after a turn for Codex to start the
  next (`GOAL_NEXT_TURN_WAIT_MS`). Stop pauses the goal, then interrupts the
  running turn, or ends at once between turns.

Validation:

- `pnpm check`: scratch, lint (one existing warning in
  `chat-runtime-question.test.ts`), typecheck, 248 test files / 1886 tests
  passed. One full run had `desktop-host.test.js` fail to load; it passed
  alone and on the next full run.
- `command-dispatch.test.js` (parsing, catalog match by name and alias,
  path-like text stays prose, continuation turns, catalog failure, session
  rule), `codex-commands.test.js` (goal subcommands, review targets, a goal
  followed across two Codex turns with no `turn/start`, Stop pauses before
  interrupting, status reply without a turn, refusal without a thread,
  persistent `thread/start`).
- Real CLI (`codex-cli 0.172.0`, `gpt-6.2-sol`) through
  `getProvider("openai").stream`: `/goal Create a file named done.txt …`
  ran in full-access mode, created the file, and ended with "Status:
  complete" (13.5 s). In ask mode the same goal stopped at a tool approval as
  an ordinary turn does. `/compact` with the goal run's thread as the saved
  session, from a new app-server process, forked the persistent thread and
  compacted it.

Remaining: in the running app, a goal and `/goal clear` survive a reload;
needs a user-controlled restart so the host loads the new code.

## CMD-03: Command catalog and the composer's `/` menu

Status: see the status after Validation below

Problem and trigger: without a menu the user must know each provider's command
names, and a typo is silently sent as prose.

Scope:

- Host: `electron/api/commands/index.js`, `listProviderCommands({ provider,
  projectPath, force })`, cached like `listProviderSkills`. One discoverer per
  provider with a `commands` capability. Entry shape: `name`, `description`,
  `argumentHint`, `aliases`, `source` (`builtin` or `custom`).
- Route `commands` in `HOST_ROUTES` (`remote: "view"`), zod schema, route
  client method.
- Renderer: `provider-commands.ts` and `use-provider-commands.ts` mirroring
  the skill catalog cache (keyed by provider, Host and path).
- `composer-draft.ts`: an active command token exists only when `/` is the
  first character of the draft. `ComposerMenu` gains `kind: "command"`,
  `ComposerSegment` gains `command` (highlighted like a typed skill). The text
  stays the literal `/name`; nothing new is serialized, since the host decides.
- `chat-composer.tsx`: render the menu with description and argument hint.
- Commands tagged terminal-only by the provider (Claude's
  `terminal_slash_commands`) are left out of the catalog.

Excluded: the stash composer and saved prompts offering the menu (they send
text, so a typed command still works).

Completion criteria:

- Typing `/` at the start of an empty draft in a chat on a provider with
  commands opens the menu; picking inserts `/name `; arrow keys, Enter, Tab
  and Escape behave as the skill menu does.
- `/` anywhere else in the draft, or on a provider without commands, opens
  nothing.
- Switching the chat's provider swaps the list; a catalog error shows nothing
  and blocks nothing.
- Works for a Project on an SSH or paired Host (catalog read from that Host).
- `composer-draft.test.ts` covers the token rule and the menu; a fixture-page
  inspection per the development tools guide.

Validation: `pnpm check`; screenshots in both themes.

Status: implemented; native UI inspection pending.

Scope as built (changes from the text above):

- Claude's `terminal_slash_commands` is only on the init message of a query
  that was sent a prompt; the catalog is read without one, so those four
  (`doctor`, `color`, `focus`, `reload-plugins`) were still listed. CMD-06
  leaves them out by name instead.
- Names the provider's Skill catalog lists are left out of the command
  catalog, so a skill is offered once, as `$name`. Grok has no Skill catalog
  in Dream, so its skills stay in its `/` menu.
- The catalog keeps the provider's order, built-ins first; `source` is
  `builtin` only where the provider marks it (Claude, Codex's table).
- The host remembers a catalog for 5 minutes (15 s after a failure); the
  renderer for 60 s.

Validation:

- `composer-draft.test.ts`: `/go` opens the command menu, Enter picks `goal`
  and inserts `/goal `, the command segment is highlighted and sent as typed;
  `/` elsewhere and `/src/app` open nothing; an alias matches; unknown names
  stay prose; a provider without commands reads no catalog.
- `host-routes.test.js` holds the new `commands` row against both listeners.
- Catalogs read through `listProviderCommands` on this machine: Codex 3
  (1.6 s), Claude 160 after removing its skills (1.5 s), Grok 144 (2.0 s),
  OpenCode 2 (`init`, `review`; 3.7 s).

Remaining: inspect the menu in the running app in both themes (the fixture
page has no composer, and the running dev host needs a restart to serve
`/api/commands`); a Project on an SSH or paired Host.

## CMD-04: OpenCode, Grok, and the rest of Codex's table

Status: see the status after Validation below

Scope:

- OpenCode: catalog from `client.command.list()` on the OpenCode server
  (`opencode-server.js` stays the only place one is started). A command turn
  calls `session.command` with the turn's agent and model in place of
  `session.prompt`; the event subscription and translation are unchanged.
- Grok: `acp-stream.js` records `available_commands_update` for the catalog;
  a cold catalog read uses the session `grok-acp.js` already opens for models.
  A command turn sends the unlabelled prompt from CMD-02.
- Codex: `/compact` (`thread/compact/start`) and `/review` (`review/start`)
  added to the table.

Completion criteria:

- Each provider's catalog lists what its CLI lists; one command per provider
  run manually against the real CLI and recorded here.
- OpenCode's resume rule and tool budget still apply to a command turn.
- Adapter tests: `opencode-stream.test.js` for the command call,
  `acp-stream.test.js` for the update and the bare prompt.

Validation: `pnpm check`; the manual runs.

Status: done (2026-12-01).

Scope as built: Grok's catalog is a cold ACP session that is never prompted
(`commands/grok-commands.js`); live turns do not feed it. OpenCode command
turns pass `model` as `providerID/modelID`, as its command endpoint takes it;
the tool budget is not sent on a command turn (the endpoint has no `tools`).

Validation:

- `acp-stream.test.js`: a command's prompt is exactly `/goal status` with the
  handoff and references dropped; a command on a session that could not be
  loaded is refused before `session/prompt`. `opencode-stream.test.js`: a
  command goes to `session.command` on the saved session with its arguments.
- Real CLIs: Grok 1.0.97 `/goal status` answered "No goal is currently
  set…" (1.6 s). OpenCode with `opencode/big-pickle` `/review done.txt`
  ran a tool and answered (27.5 s).

Remaining: Codex `/review` against the real CLI.

## CMD-05: Claude

Status: see the status after Validation below

Scope if a raw message can be sent through the provider: `claude-stream.js`
sends the command turn's user message without the `Human: ` framing; the
catalog comes from `supportedCommands()` captured through `onQueryCreated`,
with a cold read from a short-lived query. Legacy `commands/*.md` files that
the Skill catalog lists as `kind: "command"` move to the command catalog so
they are offered once.

Scope if it cannot: either a small upstream change to
`ai-sdk-provider-claude-code` (an opt-out of the prefix), or a second path in
`claude-stream.js` that calls the Agent SDK's `query()` for command turns and
translates its messages to agent-turn calls. The second is a new adapter path
with its own permission and session handling, and is decided with the user
before starting.

Completion criteria:

- `/goal <condition>` and `/compact` run in a Claude chat and their output is
  in the transcript; a command that makes no model call still ends the turn
  with its text.
- Permission mode, checkpoints, browser tools and the Provider session
  fingerprint behave as on an ordinary turn.
- `claude-stream-sdk.test.js` covers the unprefixed message; one manual run
  recorded here.

Validation: `pnpm check`; the manual run.

Status: done (2026-12-01), on the direct Agent SDK path (user decision).

Scope as built: `@anthropic-ai/claude-agent-sdk` is a direct dependency at
the version the provider uses (0.3.283). `claude-stream.js` builds Claude
Code's options once (`buildClaudeOptions`) for both paths, so permission mode,
`canUseTool`, hooks (compaction), MCP and browser tools, skills, setting
sources and fast mode are the same; the SDK's `env` replaces the environment,
so the command path merges `process.env` as the provider does.
`claude-command-turn.js` sends the bare `/name args` as the only streamed user
message and translates assistant text, thinking, tool use and tool results;
text Claude Code injects as a user message (Stop hook feedback) and subagent
messages are not shown. Legacy `commands/*.md` stay in the Skill catalog (see
CMD-03), not moved.

Validation:

- `claude-command-turn.test.js`: translation, a synthetic answer without a
  native message id, the raw first message and `resume`, an error result
  fails the turn with Claude Code's reason, Stop aborts the query.
- Real CLI (Claude Code 2.1.334, `haiku`) through
  `getProvider("anthropic").stream`: `/context` returned its usage table
  with no model call; `/goal you have replied with the word DONE in two
  separate assistant turns` answered "Goal set: …", then two assistant turns
  joined by the Stop hook, in one Agent turn (7.3 s).

Remaining: `/compact` in a resumed Claude chat in the running app;
checkpoints and the Provider session fingerprint on a command turn observed
in the app.

## CMD-06: Leave out commands Dream owns; Codex `/status`, `/mcp`, `/init`

Status: done (agreed with the user 2026-12-01).

Decision: a provider command that changes what Dream owns is not offered. Dream sets
the model, effort, speed and access on every turn and keeps the chat's
title and history; a command that changes them in the agent's session
leaves the toolbar showing one thing while the agent does another, until
Dream's next turn quietly undoes it. Commands for the provider's terminal
app, or only for its hosted sessions, are left out with them.

Scope as built:

- `DREAM_OWNED_COMMANDS` in `electron/api/commands/index.js`, per provider,
  applied when a catalog is read. A left-out name is not in the catalog, so
  typing it sends ordinary text. Matched by name, since Grok marks no command
  built in.
  - Claude: `config`, `effort`, `fast`, `model`, `clear` (aliases `reset`,
    `new`), `rename`, and terminal or hosted-only `__remote-workflow`,
    `color`, `doctor`, `focus`, `heapdump`, `reload-plugins`,
    `workflow-launch-exec`.
  - Grok: `always-approve`, `statusline`.
  - Codex's terminal commands that duplicate Dream (`/model`, `/fast`,
    `/permissions`, `/rename`, `/undo`, `/new`) were never in its catalog.
- Codex gains three commands with app-server equivalents:
  - `/status`: `account/rateLimits/read`, answered at once (plan, each
    limit window's use and reset time, credits, resets available).
  - `/mcp`: `mcpServerStatus/list` on the chat's thread, every page,
    answered at once (each server's connection state and tool count).
  - `/init`: no app-server request exists, so the turn is ordinary, with a
    prompt to write AGENTS.md in place of the typed command. As in Codex's
    terminal app, an existing AGENTS.md is left alone with a reply.

Validation:

- `pnpm check`.
- `electron/api/commands/index.test.js` (left-out names and aliases, Grok by
  name, Codex's catalog); `codex-commands.test.js` (status text, MCP paging,
  init prompt or reply, the init turn's prompt replacing `/init`).
- Real CLIs: Claude's catalog went from 160 to 147 and Grok's from 144 to 142,
  with none of the listed names left. Codex `/status` and `/mcp` answered from
  codex-cli 0.172.0; `/init` wrote AGENTS.md in a scratch project and a second
  `/init` replied that it already exists.

## CMD-07: `$` is skills and `/` is commands, on every provider

Status: done (asked for by the user 2026-12-01).

Decision: the user should not need to know how each CLI stores things. The
`$` menu offers every skill the provider can run, and only skills; the `/`
menu offers its commands, and only commands. Where a CLI cannot take one of
them natively, Dream shims it.

Findings:

- Claude's `supportedCommands()` lists commands and skills together and does
  not mark which is which. `reloadSkills()` lists the skills the model may
  load, including plugin (`plugin:name`) and bundled skills, but leaves out
  skills with `disable-model-invocation`.
- Grok's `available_commands_update` lists both too; a skill's entry has
  `_meta.path` pointing at its SKILL.md. Grok skips project skills in folders
  it does not trust (its own rule).
- OpenCode's command list holds commands only; Codex has none.

Scope as built:

- `electron/api/commands/catalog.js`: one cached read per provider, Host
  path and 5 minutes, of `{commands, skills}`; a skill change on disk clears
  it. The Claude and Grok readers split their CLI's list.
- Command catalog: commands only. A name the Skill catalog lists as a skill
  (not a command file) is left out. Skills Claude or Grok run when typed as
  `/name` are returned apart as `skillCommands` for command dispatch, and the
  route does not send them.
- Skill catalog: Claude adds its installed plugins' skills, read from
  `installed_plugins.json` and each plugin's manifest (so a user-only one is
  pointed at its SKILL.md), kept when Claude lists the name; then any skill
  only Claude's list knows (bundled). Grok gains a Skill catalog from its
  list, with the `slash` dispatch Antigravity uses (`/name` prefix).
- Composer: the `$` menu leaves out command files; Settings > Skills has a
  Grok tab.

Validation:

- `pnpm check` (except a stray `sessions/` folder a test run left before
  `read.test.js` stubbed the CLI read).
- Tests: the split for Claude and Grok, the menu and `skillCommands`, plugin
  manifests, merging listed skills, dispatch of a skill typed as `/name`, the
  composer's `$` menu.
- Real CLIs: no name is in both menus on any provider. Claude: 28 commands,
  213 skills; Grok: 16 commands, 127 skills; Codex 6 and OpenCode 2 commands.
  Grok `$user:wait-what` and `/user:wait-what` both loaded the skill. Claude
  `$echo-word` (Skill tool) and `/echo-word` (Agent SDK) both answered from a
  project skill; `$mattpocock-skills:ask-matt` is pointed at its SKILL.md.

Remaining: Claude's bundled skills that the model may not load (`verify`,
`batch`, `debug`, …) have no file to read, so they cannot be told from
commands and stay in the `/` menu.

## Deferred

- Antigravity: no way to list commands is known; the `/name` prefix path
  exists for skills only.
- A goal indicator (objective, status, budget) in the chat header for Codex,
  read from `thread/goal/get` and the goal notifications.
- Delegated tasks launching a child with a command.
- The stash composer and saved prompts offering the `/` menu.
- Grok's `session/prompt` timeout is 30 minutes; a longer `/goal` fails the
  turn.
- A Codex chat whose live thread is still an ephemeral one from before this
  change answers `/goal` with Codex's "ephemeral thread does not support
  goals" until its app server restarts.

## Recovery

Task: docs/architecture/tasks/agent-commands.md, CMD-01 to CMD-07
Status: CMD-01, CMD-02, CMD-04, CMD-05, CMD-06, CMD-07 done; CMD-03 implemented
Remaining: checks in the running app after a user-controlled restart (menu
in both themes, reload survival, Claude /compact, SSH/paired Host); Codex
/review against the real CLI
Validation: pnpm check passed (248 files, 1886 tests); real-CLI runs per
candidate above
