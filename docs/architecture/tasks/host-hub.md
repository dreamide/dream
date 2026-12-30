# Host as a hub

Making the Host a product of its own: a new agent-driven app or workflow is
pointed at a Host with a token and writes none of the code for models,
skills, worktrees, MCP servers or remote access. Dream's own views become
the Host's first client.

Status of the whole document: agreed; HUB-01 to HUB-03 implemented.

Direction (user, 2026-12-05): the Host handles every complexity of dealing
with models, including skills, worktrees, MCP and remote access. A new app
points at the Host "more like an API or MCP interface", which needs a
concrete communication and auth model. Package layout alone is not the goal.

Agreed scope (user, 2026-12-05): decisions D1 to D9 below as written, the
communication and auth models as written, and where Host settings are
stored (HUB-02). No candidate has been narrowed.

## Vocabulary used here

GLOSSARY.md reserves **workspace** for one client's open Projects. What the
View switcher changes between is a **view**. A new "workspace" in
conversation is a new view here. **Project**, **Chat**, **Chat run** and
**Agent turn** keep their meanings.

Terms this document proposes, for GLOSSARY.md when their candidate lands:

- **Operation**: one thing a client asks of a Host, defined once (name,
  input, output, the Grant it needs, its handler) and reachable two ways: as
  an HTTP route and as an MCP tool.
- **Hub API**: the Operations a Host promises to apps, under `/api/v1`. Smaller
  and steadier than the Route table Dream's own UI uses.
- **App token**: a credential an operator gives an app or workflow. It
  carries a Grant and is revocable.
- **Grant**: what a credential allows: a scope (`view`, `operate`,
  `manage`), a **project reach** (every Project, only those it created, or
  named ones) and a **permission ceiling** (the highest permission mode a
  Chat run it starts may use).
- **Host settings**: defaults the Host holds for every client: the default
  Provider and model, enabled models, the default permission mode, change
  checkpoints, and the MCP servers agents get.
- **Project kind**: an open, namespaced string naming what a Project is for.
  A Host does not interpret kinds it has no rules for.
- **App data**: JSON a client keeps on a Project or Chat under its own key.
  The Host stores and returns it untouched.
- **Managed folder**: a Project folder the Host made and removes with the
  Project (today's chat folder and bot home).
- **Protocol**: everything a Host and a client must agree on. Nothing else
  is shared between them.
- **View definition**: what a view registers with the shell.
- **Client SDK**: UI-free code for reaching Hosts.

## Background (verified 2026-12-05)

Counts came from grep and `wc` on that date. Check one again before relying
on it.

### What is already there

Do not rebuild these:

- The Host runs as its own process, detached by default, and standalone as
  `dream-host` (`electron/host/dream-host.js`, `docs/host-service.md`).
  `electron/host/host-boundary.test.js` keeps Electron out of it.
- Identity, a protocol version and capabilities (`electron/host/protocol.js`),
  a Route table of 111 routes with a scope each
  (`electron/shared/host-routes.js`), a Remote listener with Tailscale and
  Cloudflare, and a resumable Host socket.
- Durable Chat runs with a queue, Stop and Pause; a turn stream replayable
  from its first byte; transcripts the Host saves itself.
- Skills resolved on the Host: a plain `$name` in the message text gives the
  same result as Dream's composer (`electron/api/chat/skill-dispatch.js`).
- Worktree directories decided by the Host
  (`electron/api/project-git/worktree-lifecycle.js`).
- The Host already speaks MCP to its own agents: `delegate_task`,
  `task_status`, `task_cancel` and `orchestration_capabilities`
  (`electron/api/chat/delegation.js`), served by one shared handler
  (`electron/api/shared/mcp-handler.js`). These are "start a run and ask how
  it went", limited to a running turn's own token.
- Bots show the Host owning everything for an unattended run: ids, folder,
  Chat, model, permission limit and MCP servers all come from the Host's own
  rows (`electron/host/bots.js`, `bot-schedule-store.js`).

### What a new app must do today

To run one prompt in a new folder and read the answer, a client must:

1. Invent a Project id and a Chat id and send both as whole rows through
   `POST /api/catalog/changes`, with `path`, `provider`, `model`,
   `permissionMode`, `title` and timestamps. No route creates a Project or
   Chat from a name or path. `POST /api/bots` is the only route where the
   Host makes ids.
2. Send `POST /api/chat/submit` with `provider`, `model`, `projectPath`
   (required by `electron/api/chat/schema.js:50`, then overridden by the
   Host's own lookup), `permissionMode`, `mcpServers` and
   `checkpointsEnabled`. The Host cannot fill these in: it holds no settings
   of its own except remote access and each Bot's row. The default model,
   enabled models, default permission mode, checkpoints and MCP servers are
   the desktop's `AppSettings`.
3. Read the turn from `GET /api/chat/:chatId/stream`, and find an approval's
   id inside that stream: no route lists pending approvals, which live in
   Host memory (`electron/api/tool-approvals.js`).
4. Generate the Chat's title (`POST /api/chat-title` returns one without
   saving it) and write it back with a new `updatedAt`. The Host never
   updates either for a turn, so a Chat started by a client that skips this
   stays "New chat" at its creation time.
5. For a worktree, call the route that runs `git worktree add`, then build
   the worktree record and the Project row itself
   (`src/components/ide/store/worktree-actions.ts`).
6. Delete a removed Chat's checkpoints itself
   (`/api/checkpoint-delete-chats`).

### How a client authenticates today

- **Launch token.** Header `x-dream-api-token`, written to an owner-only
  `host.json` (`electron/host/run-directory.js`). It is the local operator:
  every scope, every Project. Local listener only.
- **Device session.** A pairing code typed on another computer becomes
  `dsess.<id>.<secret>`, kept as an HttpOnly cookie or sent as a bearer. The
  Host stores a verifier only. It expires after 30 days unused, has a scope
  of `view`, `operate` or `manage`, and works on the Remote listener only.
- **Run token.** One per turn, for that turn's agent to call the
  orchestration tools.

What is missing for an app:

- No credential for something that is not a person's device: nothing
  long-lived, named, non-interactive and usable on the local listener.
- No isolation. A session reaches every Project and can read any file by
  path (backlog). Scopes say what kind of action, never where.
- A web app on another origin is refused: the Remote listener rejects any
  `Origin` that is not its own (`electron/api/remote-app.js`).
- An agent run for a client acts as the Host's OS user at whatever
  permission mode the request names. Only Bots have a limit.

### Other coupling

- The contract is source files. `src/` imports from `electron/` by relative
  path in 90 files; responses are typed by hand in the renderer; catalog
  events are untyped; `SUPPORTED_HOST_PROTOCOLS` is `{ min: 1, max: 1 }`;
  `assertRuntimeCompatible` has no caller.
- The Host accepts three kinds of Project. The codec turns anything that is
  not `bot` into `chat` (`normalizeProjectStandalone`,
  `electron/shared/persisted-state-codec.js:637`). Every catalog write
  rebuilds `metadata` from a fixed key list (`projectToCatalogRow` at codec
  line 1514, called at `electron/host/catalog-store.js:235`), so two
  different clients on one Host erase each other's data.
- One renderer, one store, three hard-coded views. Sixteen files outside
  `chats/` and `bots/` branch on Project kind. An abandoned registry sits at
  `src/components/ide/workspaces/registry.ts`.
- One codec, one schema file and one write registry serve both the Host's
  database and the desktop's.

## The communication model

One set of Operations, defined once, reached three ways.

**1. HTTP.** JSON requests under `/v1`, on both listeners. A Chat run's
events are the existing turn stream, which is the AI SDK UI message stream
over server-sent events, resumable by offset. Everything else a client
follows is the catalog channel, offered as server-sent events as well as on
the Host socket.

**2. MCP.** One endpoint (`/mcp`, Streamable HTTP) on both listeners, taking
the same bearer token. Each Operation marked for it is a tool with the same
input schema. Any MCP client can drive a Host with no code: an agent CLI, a
workflow tool, another Host's agent.

**3. The Client SDK.** A typed wrapper over the HTTP binding that adds
connection state and resume. Optional: nothing in it is required to use a
Host.

The Operations (names are proposals; HUB-03 fixes them):

| Group | Operations | Notes |
| --- | --- | --- |
| Host | describe | Identity, protocol, capabilities, the caller's Grant |
| Models | list | Providers, readiness, models |
| Projects | create, list, get, update, remove | The Host makes the id. Create takes a path, or a kind for a Managed folder |
| Worktrees | create, finish | Create makes the checkout and the Project |
| Chats | create, list, get, remove | Get returns a transcript page |
| Runs | start, get, stop, events | Start needs only a prompt and where to run it |
| Approvals | list, answer | Pending approvals with tool and input |
| Files | list, read, write | Project-relative |
| Events | subscribe | Catalog changes, turn endings, approvals |
| Settings | get, update; MCP servers; skills | `manage` |
| Tokens | create, list, revoke | `manage` |
| Bots | as today | Already Host-owned |

The call that defines the goal:

```
POST /v1/runs
Authorization: Bearer dapp.<id>.<secret>
{ "prompt": "Summarize the notes in this folder",
  "project": { "kind": "example.notes" } }

202 { "runId": "...", "chatId": "...", "projectId": "..." }

GET /v1/runs/{runId}?wait=30
200 { "status": "finished", "text": "...", "approvals": [] }
```

Model, Provider, permission mode, MCP servers, skills, checkpoints, ids,
folder, title and timestamps are the Host's. The app may override what its
Grant allows.

The existing `/api/*` routes stay as Dream's own contract. Dream's UI moves
to the Hub API where the two overlap, and the code it no longer needs is
deleted then.

## The auth model

**Principals.** Four kinds of caller, one check.

| Principal | Credential | How it is obtained | Listeners |
| --- | --- | --- | --- |
| Operator | launch token | owner-only file on the Host's machine | local |
| Device | `dsess.…` session | pairing code | remote |
| App | `dapp.…` App token | made by the operator or a `manage` caller | both |
| Turn | run token | made by the Host for one turn | local |

**App tokens.** Created with `dream-host token create`, in Settings, or by
exchanging a pairing code whose creator set the Grant. Sent as
`Authorization: Bearer`. The Host keeps only a verifier, as it does for
sessions, records the last use, and revokes at once, closing the token's
streams. No idle expiry unless one is set.

**Grant.** Every principal has one; the operator's is everything.

- *Scope*: `view`, `operate`, `manage`, as today.
- *Project reach*: `all`, `own` (Projects this token created, with their
  worktrees and delegated Chats) or named Projects. Outside its reach a
  Project does not exist to the caller: not listed, not found, no events.
- *Permission ceiling*: the highest permission mode a Chat run it starts may
  use, applied as a Bot's permission limit is
  (`electron/host/bot-permissions.js`).

Defaults for a new App token: `operate`, `own`, `auto-accept-edits`.

**What reach does and does not protect.** It limits what the API will do for
a token. It is not an operating-system boundary: an agent run for that token
still executes as the Host's OS user. The permission ceiling is what bounds
the agent, and a token whose ceiling is `full-access` can reach anything
that user can.

**Browser apps.** An App token may name allowed origins. Requests from them
are accepted cross-origin with the bearer only, never a cookie. None by
default.

**Approvals.** A caller with `operate` answers approvals for Chat runs in
its reach. A run nobody answers ends as an unattended Bot run's does
("Approval expired.", 30 minutes).

## Decisions

Confirmed by the user on 2026-12-05. Reopening one is a change of scope:
record it here before acting on it.

- **D1. The public surface is a new Hub API**, not the existing 111 routes.
  Those were shaped by Dream's UI (catalog diffs, git panels) and would be a
  poor promise to keep. (HUB-03)
- **D2. One Operation table, two bindings.** HTTP and MCP are generated from
  the same definitions. (HUB-03, HUB-05)
- **D3. Settings and MCP servers move to the Host.** Dream's Settings then
  edit the Host's values, per Host. MCP server secrets (environment values,
  headers) are stored in the Host's data directory and shown only to a
  `manage` caller. (HUB-02)
- **D4. Grants as described**, with isolation at the API and the permission
  ceiling as the bound on agents. No operating-system sandbox. (HUB-04)
- **D5. Bearer tokens, no OAuth yet.** MCP clients that take a header work.
  Those that insist on OAuth discovery wait. (HUB-04, HUB-05)
- **D6. The Host's unit of work is an Agent turn in a folder.** No direct
  image or video model endpoints; non-text output is files in the Project
  folder made by the agent's tools. (Deferred)
- **D7. One repository, several packages.** The Host gets its own package,
  version and release; its own repository only when a client outside this
  one exists. (HUB-08)
- **D8. Views are packages compiled into one shell**, not separate apps or
  plugins loaded at run time. (HUB-09, HUB-11)
- **D9. pnpm workspaces; Turborepo optional**, for cached checks only.
  (HUB-06)

## Order

Three stages. Each candidate leaves the app working.

1. **The Hub API**, built in the current layout: HUB-01 to HUB-05. This is
   the stated goal and needs no file moves. Until HUB-07 the API was a
   preview; since then the Protocol lock holds `/v1` still.
2. **The Host as a product**: HUB-06 to HUB-08.
3. **Dream as the first client**: HUB-09 to HUB-12. HUB-09 depends on
   nothing and can start at any time.

HUB-06, HUB-08 and HUB-11 move many files: start each from a clean working
tree, land it alone, and change no behaviour in it.

## Working this document

- Take one candidate at a time, in order. Finish its criteria, or record
  what is left under "Remaining/deferred", before the next.
- Start a candidate by checking the Background facts it rests on against the
  code. They were true on 2026-12-05, and line numbers move.
- A candidate fixes behaviour and what must be observable. Names, paths,
  table shapes and file layout are yours to choose within that. Where a
  candidate lists "Open choices", write your choice under it before coding.
- Stop and ask when a criterion cannot be met as written, when a decision
  above would have to change, or when the work would alter a stored format
  an older Host or client reads.
- Stage 2 and stage 3 candidates are outlines. Before starting one, bring
  its scope and criteria up to the detail of HUB-01 and have the user agree
  the result.
- Do not commit, push or create a branch unless asked. Leave changes in the
  working tree that are not yours: on 2026-12-05 it held uncommitted work in
  `src/components/ide/bots/`, `file-code-editor.tsx` and the locale files.
- Use pnpm. Do not start a dev server. `pnpm check` is the gate, and
  `docs/development-tools.md` describes how to inspect the running app.
- Update GLOSSARY.md with the candidate that makes a term true, and this
  document's status, validation and Recovery section as you go.

## HUB-01: Open Project kinds

Status: implemented

Problem and trigger: a Host accepts three kinds of Project and erases what a
client does not know. A new app's Projects therefore need a Host change, and
two different clients on one Host corrupt each other.

Scope: the Host catalog (`electron/host/catalog-store.js`,
`electron/host/catalog.js`), the catalog channel, the codec's row mapping
and its decode, chat folders and bot homes, and the renderer's catalog
requests.

- **Kind.** `standalone.kind` accepts any string of lower-case dotted
  segments. `chat` and `bot` keep every rule they have. A Project with no
  `standalone` is still a folder the user picked. The stored shape does not
  change, so there is no migration.
- **A client names the kinds it wants.** The catalog list and the catalog
  channel take the kinds a client shows. The Host sends only those
  Projects, their Chats and the events about them. A client that names none
  gets `chat`, `bot` and Projects with no kind, which is what every client
  released before this change expects. Dream's renderer names those three.
  This is how a new kind stays out of a client that has no view for it; it
  is not access control, which HUB-04 adds on the same mechanism.
- **Kind is fixed at creation.** The Host ignores a catalog change that
  would alter an existing Project's kind, as it already protects a Bot's
  (`catalog-store.js:234`). Converting a Standalone chat keeps its route.
  This protects a new kind from a client released before this change, which
  would rewrite it as `chat`.
- **App data.** `metadata.app` on Projects and Chats: an object keyed by the
  client's id. The Host stores and returns each entry untouched, limits the
  total per Project or Chat (propose 64 KiB), and applies a write per key: a
  writer that omits a key leaves it, one that sends `null` removes it.
- **Nothing unknown is lost.** A client that does not know an App data key
  leaves it intact after loading the catalog, renaming that Project and
  saving. The same holds for any other `metadata` key the writer's codec
  does not list.
- **Managed folders for any kind.** One module replaces the separate chat
  folder and bot home creation (`electron/host/chat-folders.js`,
  `bot-homes.js`): new kinds get `~/.dream/projects/<kind>/`, with the
  existing owner tag in each folder's name, optional seed files, the
  existing refusal of a root inside a git checkout, and removal with the
  Project only for a folder under that root carrying this Host's owner tag.
  Existing chat folders and bot homes keep their paths and names.
- Advertise the capability `project-kinds`.

Open choices: the request field that names kinds, and how a Project with no
kind is named in it; the App data size limit; the folder name within a
kind's root.

Choices made (2026-12-05):

- `kinds: string[]` on `POST /api/catalog` and on the host socket ticket
  request (`POST /api/host-socket-ticket`), so a socket's view is fixed
  before its first event. A Project with no kind is named `folder`, which
  is therefore never a Project's own kind.
- App data limit 64 KiB of JSON per Project or chat. A write over it keeps
  the stored App data, applies the rest of the row, and is reported in the
  change result's `appDataRefused`.
- A kind's folder: `~/.dream/projects/<kind>/<slug of name>-<id8>-<owner>`,
  created by `POST /api/project-folders` (`projectId`, `kind`, optional
  `name` and seed `files`). [AW-02](agent-workspaces.md#aw-02-bring-back-bots-as-a-view)
  assigns `dream.bot` a dedicated root at `~/.dream/bots/`.
- Kind-fixing allows exactly one change: a standalone chat becoming a
  folder (conversion). Every other change keeps the stored record.
- The catalog index fails open for an id it does not know only for a client
  that shows every built-in kind (as every client did before), and closed
  for any other.

Excluded: creating Projects by Operation (HUB-03); any view.

Completion criteria:

- The two-clients test (`catalog-two-clients.host.test.ts` is the pattern):
  two clients each write their own App data key on one ordinary Project;
  each then renames the Project; both keys survive.
- A client that names no kinds, and one that names only `chat`, neither list
  a Project of kind `example.notes` nor receive an event about it or its
  Chats, on the catalog request and on a resumed catalog channel. A client
  that names `example.notes` gets both.
- A catalog change that sets an existing Project's kind to another value
  leaves the kind as it was.
- Removing a Project of a new kind removes its Managed folder and nothing
  outside the root; a folder without this Host's tag is left.
- Dream's renderer, run against a Host holding a Project of kind
  `example.notes`, shows nothing of it and leaves it intact.
- Standalone chats and Bots behave as before, shown by their existing tests.

Status: implemented (2026-12-05).

Validation: `src/components/ide/store/catalog-kinds.host.test.ts` (a real
host): two clients' App data on one Project survive each one's rename and
`null` removes one key; clients naming no kinds or only `chat` neither list
nor receive anything of an `example.notes` Project or its chat, on the
catalog request and on a resumed socket, while a client naming it gets
both; changing an existing Project's kind leaves it; Dream's load, decode
and catalog sync against such a host show none of it and leave it and an
ordinary Project's App data intact; removing a kind's Project removes its
Managed folder and leaves an untagged folder under the same root.
`electron/host/managed-folders.test.js` covers seeds outside the folder,
duplicate or clashing seed paths, the git refusal, removal by tag and id,
a tagged link never removed through, and the sweep;
`catalog-events.test.js` the per-view broadcast and replay, a removed
Project's late events reaching the same clients (removed entries are kept
in the index), a queue event naming chats of two kinds, and a Project
removed before the index loads; `catalog-store.test.js` App data per key
and its limit, unknown metadata keys kept, and invalid kinds refused;
`persisted-state-codec.test.js` Dream's decode leaving out other kinds.
`pnpm check` passes.

Remaining/deferred: none.

## HUB-02: Host settings

Status: implemented (2026-12-05).

Problem and trigger: the Host cannot start a Chat run by itself, because the
model, the permission mode, checkpoints and MCP servers exist only in the
desktop's settings. Every client would need its own copy of each.

Scope: a settings store in the Host's database, and resolution of a run's
configuration on the Host.

- **Host settings**: default Provider, model, speed and reasoning effort;
  enabled models per Provider; default permission mode; change checkpoints;
  the model for generated titles and git text.
- **MCP servers** kept by the Host, with the fields the request schema
  already has (`electron/api/chat/schema.js:3`). Secret values are returned
  only to a `manage` caller; others see names and whether a value is set.
- **Resolution.** A run's configuration is: the request's overrides, else
  the Chat's, else the Project's, else Host settings. The Host applies the
  enabled-models narrowing the renderer applies today
  (`src/components/ide/chat/chat-model-selection.ts`) and the Provider's
  `mcp` capability. `provider`, `model`, `projectPath`, `permissionMode`,
  `mcpServers` and `checkpointsEnabled` all become optional in the submit
  schema.
- **Dream's Settings** read and write the Host's values for the Host being
  configured. On first connection after the change, the desktop sends its
  existing values to its Home host once, and never overwrites values a Host
  already has.
- Advertise the capability `host-settings`. Against a Host without it, the
  renderer keeps sending everything as it does now.
- **Where it is stored** (agreed 2026-12-05). Host settings and MCP server
  definitions are rows in the Host's state database, in tables of their
  own, written through named State writes and announced on the catalog
  channel. The schema's existing `config` table is the desktop's and is not
  reused. MCP secret values (environment values, headers) are kept out of
  the database, in an owner-only file in the Host's data directory beside
  `host-identity.json`, because the database is copied, backed up and can be
  moved apart from the data directory. A secret is written before the
  definition that names it, and a definition whose secret is missing reads
  as "not set". Identity, remote access and start-up options stay where
  they are.

Open choices: the table shapes; the secret file's name and format; the
catalog event kind for a settings change; how Settings picks which Host it
is editing.

Choices made (2026-12-05):

- Tables `host_settings` (`key`, JSON `value`) and `host_mcp_servers` (`id`,
  unique `name`, `sort_order`, JSON `definition` naming its secrets' keys as
  `envKeys` and `headerKeys`), migration `0018_host_settings`. Setting names
  are the desktop settings' own (`HOST_SETTING_KEYS`); the default Provider
  follows from the default model, as on the desktop.
- Secrets file `host-secrets.json` (0600) beside `host-identity.json`,
  `{ format: 1, mcpServers: { <id>: { env, headers } } }`, replaced whole by
  rename; a database other than `dream.db` has `<database>.host-secrets.json`.
  Secrets are written before the definitions, and dropped after them.
- Catalog event `{ kind: "hostSettings", origin }`, carrying nothing else:
  each client reads the settings again with what its access allows.
- Routes `POST /api/host-settings/get` (`view`; secret values only for
  `manage`), `POST /api/host-settings` (`manage`; the MCP list replaces the
  Host's) and `POST /api/host-settings/import` (`manage`; written only on a
  Host never given settings, which a marker row records).
- Settings edit the home host's Host settings, followed from when its
  catalog is accepted. A home host never given settings is not followed
  (its defaults would replace the client's) and takes the client's next
  change. A write carries only the settings that changed, and the MCP list
  only when it changed. Every other host is sent each run's MCP servers and
  checkpoints setting with the run, as before.
- Model and permissions are resolved at submit and stored with the run
  (delegation reads the parent's); MCP servers at execution, so secrets are
  never in `chat_runs`. A chat always keeps its own permission mode, so the
  Host's default applies to a request with no chat; a request's and a Bot's
  model run as sent, unnarrowed (a Bot's Project and home chat carry its
  model). A request naming a Provider, speed or effort but no model has
  them applied. A scheduled Bot run no longer stores its MCP servers: they
  are the Bot's enabled ones, settled when it runs. The Host narrows in its
  enabled models' order, where the renderer uses the Provider's listed
  order.

Excluded: opening the Provider enum; per-client appearance settings (theme,
keybindings, locale), which stay the client's.

Completion criteria:

- A submit carrying only `chatId`, `requestId` and `message` runs with the
  Host's defaults and its MCP servers, shown with a fake Provider that
  records what it was given.
- Each level of the resolution order is covered by a test, including a model
  that is not enabled falling back as the renderer's rule does.
- A `view` or `operate` caller reading MCP servers gets no secret value, and
  no secret value is in the state database file.
- A definition whose secret is missing from the file loads, reads as "not
  set", and does not stop a run that does not use that server.
- Two desktops on one Host see the same enabled models and MCP servers; a
  change in one reaches the other through the catalog channel.
- The one-time import is shown not to overwrite a Host that already has
  settings, and not to run twice.
- A Bot's own model and MCP servers still win for its runs.
- Each provider adapter is accounted for where `projectPath` and
  `mcpServers` are read.

Validation: `electron/api/host-settings-run.test.js` (a real catalog and
run queue, a fake Provider recording what it was given): a submit with only
`chatId`, `requestId` and `message` runs on the Host's default model with its
MCP server and that server's secret, and the secret is in no state database
file; a server whose secret is gone reads as not set, is left out of runs and
a run still goes without it (after a restart re-reads the file); `view` and
`operate` callers read no secret value or header, `manage` does; the import
writes once and never over a Host given settings; the submit schema fills
nothing in.
`electron/api/chat/run-config.test.js` covers each resolution level, a
request's values run as sent, a Bot's model before the Host's and never
narrowed, partial request overrides, narrowing (a model no longer enabled, a
disabled Provider, a speed not offered) and MCP servers by level, Provider
capability and a Bot's disabled servers.
`src/components/ide/store/host-settings.host.test.ts` (a real host): a
desktop's offer is taken, a second client's refused and it shows the
host's, and a change on one reaches the other through `hostSettings`; a
change to settings alone sends no MCP list; a host with no settings is not
followed until it takes a client's first change.
Provider adapters read `projectPath` and `mcpServers` only from what
`executeChatRequest` resolves; the delegation scope reads the provider the
submit resolved. `pnpm check` passes.

Remaining/deferred: Settings do not yet edit a remote host's Host settings,
and runs on remote hosts still carry the desktop's MCP servers.

## HUB-03: Operations

Status: implemented (2026-12-05).

Problem and trigger: a client must invent ids, send whole rows, find
approval ids in a stream, write titles and build worktree Projects. A new
app would have to copy all of it from Dream's renderer.

Scope: an Operation table and its HTTP binding under `/v1`, in the Route
table with a mark that sets its rows apart as the Hub API. Depends on HUB-01
and HUB-02.

- **The table.** Each Operation has a name, a zod input and output schema,
  the scope it needs, whether it is offered over MCP, and a handler. The
  HTTP route is registered from it through the existing Route handler
  (`electron/api/shared/json-route.js`).
- **Projects.** Create from a path, or from a kind for a Managed folder with
  optional seed files and App data. The Host makes the id, and answers with
  the existing Project when the path is already known.
- **Chats.** Create in a Project; the Host makes the id and takes defaults
  by HUB-02's order.
- **Runs.** Start takes a prompt (text and files) and a Chat, or a Project,
  or neither, creating what is missing in one transaction as delegation does
  (`electron/host/delegation-store.js`). Get returns status, the ending, the
  final assistant text and pending approvals, and can wait up to a stated
  time for a change. Stop and events use what exists.
- **The Host finishes its own work.** After a Chat's first turn the Host
  generates and saves its title. A turn's end updates the Chat's
  `updatedAt`. Removing a Chat removes its checkpoints.
- **Approvals.** List pending approvals with their id, tool and input for a
  Chat or for everything in reach; answer by id.
- **Worktrees.** Create makes the checkout and the worktree Project with its
  record. Finish merges, removes, or both.
- **Events.** The catalog channel as server-sent events, with its cursor.
- Dream's renderer calls these where it did the same work, and its own
  copies are removed: the title call in `chat-runtime.ts`, the worktree
  record in `worktree-actions.ts`, checkpoint cleanup in
  `store/checkpoint-cleanup.ts`.

Open choices: each Operation's name, path and exact input and output; how
the Hub API's rows are marked in the Route table; how long a waiting read
may wait; which model writes titles when Host settings name none.

Answers (2026-12-05):

- **Paths** are under `/api/v1/`, not `/v1/`: every listener, guard, proxy
  and credential scope already covers `/api/*` (the local token guard, the
  desktop edge, the renderer server, the SSH host proxy at
  `/api/hosts/<id>/*`, the Remote listener's route policy and the renderer's
  `hostFetch`). A second prefix would have to be added to each.
- **Operations** (`electron/api/hub/operations.js`), each with its row:
  `host.describe` (GET `/api/v1/host`), `models.list`, `projects.list`,
  `projects.get`, `projects.create`, `projects.update`, `projects.remove`,
  `chats.list`, `chats.get` (with a transcript page; archived chats too),
  `chats.create`, `chats.remove`, `runs.start` (202), `runs.get`,
  `runs.stop` (answered once the run has ended, or after five seconds),
  `runs.events` (the turn's stream, HTTP only, resumed by `turnId` and
  `from`), `approvals.list`,
  `approvals.answer`, `worktrees.create`, `worktrees.finish`, `files.list`,
  `files.read`, `files.write`, `events.subscribe` (SSE),
  `settings.get` and `settings.update`. Input is the path parameters, the
  query and the JSON body as one object, checked by the Operation's zod
  schema; an empty body is no input, and a body that is not a JSON object
  is refused. A refusal is plain text with its status, as every route
  answers. A `requestId` that already started a run in another chat or
  Project is refused (409).
- **Marked** `hub: true` on the Route table row; its scope (`view`,
  `operate`, `manage`) is the row's `remote` scope, as for every route.
  `host-routes.test.js` and `operations.test.js` hold the table and the rows
  to each other.
- **A waiting read** waits at most 60 seconds (`wait` in seconds).
- **Titles** are written with the run's own Provider and model: the
  Provider's title model when it has one, else the heuristic every
  Provider's title falls back to. The title setting in Host settings is not
  used for chat titles. A chat is titled when no user message but the run's
  own is saved in it. Since the Host and a client both write the chat, a
  catalog write of an untitled chat keeps the stored title.
- **Run status** names for apps: `finished` for a completed run and
  `stopped` for a cancelled one; the rest are the Chat run's own.
- The local listener also takes the launch token as `Authorization: Bearer`,
  which is what `curl` and most HTTP clients send.
- A Host with the Hub API says `hub-api` in its capabilities; the protocol
  version is unchanged.

Excluded: App tokens (HUB-04); MCP (HUB-05); a stability promise (HUB-07).
File and git Operations beyond list, read and write.

Completion criteria:

- With the launch token and `curl` alone: one call starts a run in a new
  Managed folder, a second waits for and returns the answer text. No id,
  model, path or timestamp is supplied by the caller.
- The resulting Chat has a generated title and an `updatedAt` at the turn's
  end, and is indistinguishable in Dream from one Dream started.
- A run waiting on an approval lists it; answering by id resumes it; a Host
  restart leaves the run interrupted and the list empty.
- Creating a worktree by Operation yields a Project Dream shows as a
  worktree with no further client write.
- Starting a run twice with the same request id creates one run.
- Every renderer copy named above is gone, and the views behave as before:
  new chat titles, worktree create and finish, chat delete.

Validation: `electron/api/hub/hub-api.test.js` runs a real Host
(`createHost`) over HTTP with only its launch token, and a fake Provider:
one `POST /api/v1/runs` with a prompt alone starts a run in a new
`example.notes` Managed folder and a `GET /api/v1/runs/<id>?wait=30` returns
its answer text; its chat has the Host's generated title and an `updatedAt`
at the turn's end; the same request id twice starts one run; a run in an
existing chat follows on in it; refused inputs answer 400, 404 and 401; a
run waiting on an approval lists it, answering by id finishes it, and after
a Host restart a waiting run is interrupted and no approval is listed; a
worktree made by `POST /api/v1/worktrees` is a worktree Project with its
record and parent, a file is written, read and listed in it and a path
outside it refused, opening its folder again keeps its record, a worktree
made outside Dream is recorded with its main checkout's Project as parent
and a detached one as a plain folder, untracked work is not removed, and a
finish merges and removes it; events arrive as SSE with a `reset`, a change
event, and resume from a cursor. The same file also shows the chat's
`updatedAt` reaching its reply's time (only the turn-end write sets it), a
client writing the chat back untitled leaving the title, a waiting run
stopped with its approval gone, a malformed body on `worktrees.finish`
refused rather than merging, and a write through a link out of the Project,
or one that leads nowhere, refused.
`electron/api/hub/operations.test.js` holds the Operation table to the
`hub` rows and their scopes, and checks `runs.start`'s input.
`electron/host/chat-housekeeping.test.js` covers titling an untitled
chat's first message with the run's model, leaving a titled chat or one a
user had written in, a turn's end dating its chat, and a removed chat's
checkpoints (a removed folder's all at once).
Dream's renderer: `src/components/ide/store/worktree-actions.test.ts` and
`chat-branch-actions.test.ts` create and attach worktrees through
`hubCreateWorktree` and `hubCreateProject` and open the Host's Project; the
title call (`chat-runtime.ts`), the worktree record and
`store/checkpoint-cleanup.ts` are removed. `pnpm check` passes. The views
were not exercised in a running app.

Remaining/deferred:

- A paired Host older than this one has no Hub API: Dream cannot create a
  worktree through it, a listed worktree opens there as a plain folder, and
  it leaves new chats untitled and a removed chat's checkpoints in place.
  SSH Hosts install the window's own version and are not affected. The
  window checks `hub-api` only to show a title being written.
- A chat renamed in Dream in the second or two before its rename is saved
  can lose the rename to the Host's title arriving meanwhile, as any Host
  change does to an unsaved edit.
- Two `runs.start` calls for the same new folder at once: the second is
  refused (another project took the folder) rather than joining it.
- The Host keeps `/api/chat-title` and `/api/checkpoint-delete-chats` for
  older windows. Remove them once no supported client calls them.
- Skills have no Operation yet; an app reads them through the existing
  routes.
- App tokens and Grants are HUB-04; the MCP binding is HUB-05.

## HUB-04: App tokens and Grants

Status: implemented (2026-12-05).

Problem and trigger: an app has no credential of its own, every credential
reaches every Project, and nothing bounds the agent an app starts.

Scope: `electron/host/auth/`, both listeners, the Route policy, the catalog
channel, the `dream-host` command, Settings > Connections. Depends on
HUB-03.

- **App tokens** as the auth model above: `dapp.<id>.<secret>`, verifier
  only at rest, name, Grant, last use, optional expiry, revocation that
  closes live streams (as `auth.track` does for sessions).
- **Both listeners** accept a bearer App token. The local listener keeps
  accepting the launch token.
- **Grant enforcement in one place.** Every principal resolves to a Grant
  before a handler runs. Project reach filters lists, makes out-of-reach
  ids not found, filters catalog events and Host socket messages, and
  confines file Operations to Project-relative paths. Routes that take an
  absolute path (`hostDirectories`, the raw file routes) need reach `all`.
- **Creator recorded.** A Project records the token that created it. `own`
  follows worktrees and delegated Chats.
- **Permission ceiling** applied to every Chat run a principal starts or
  queues, and inherited by tasks it delegates.
- **Origins** per token for browser apps, bearer only.
- **Commands**: `dream-host token create | list | revoke`, and the same in
  Settings beside paired devices. A pairing code may carry a Grant, so an
  app can be handed a code and exchange it for its token.
- Existing device sessions get reach `all` and no ceiling, as they behave
  today.
- Project reach filters the catalog list and channel with the mechanism
  HUB-01 built for kinds.

Open choices: the token table's shape; how a Project records its creator;
the command's flags; how a pairing code carries a Grant.

Answers (2026-12-05):

- **Tables** (migration `0019_app_tokens`): `app_tokens` (id, name, scopes,
  reach, permission ceiling, origins, verifier, granted by, created, last
  used, expires, revoked; JSON checks on scopes, reach and origins) and
  `project_owners` (Project id, cascading with its Project, and the token
  id). Both are new tables: an older Host ignores them, and an older Host
  never sees an App token.
- **The creator** is recorded when a token's write creates a Project: by
  kind, with a run, or as a worktree it makes of a Project it reaches. The
  catalog index keeps the owners, so lists, ids and events are checked
  without a query. Delegated chats are in their parent's Project, so `own`
  follows them with no record of their own. A Project the operator makes
  from a token's worktree is not the token's.
- **Where the Grant is checked.** `grantRefusal`
  (`electron/api/shared/grant-guard.js`) on both listeners, for App tokens
  only: the origin, the route's scope, and, for a reach that is not `all`,
  that the route is a Hub API row. The Hub then checks each Operation's
  `reach` (`host`, `every`, `list`, `create`, `start`, `project`, `chat`,
  `run`, `approval`) before it runs, and filters lists by the Grant.
  `every` is `settings.update`: Host settings, MCP servers included, reach
  every Project's runs, so only a Grant that reaches every Project may
  change them, or read their secrets. A worktree is a new Project, made
  only under a Grant that may make one; finishing one changes its main
  checkout, so its parent Project must be in reach. A request id another
  caller is still starting a run with answers only a caller that reaches
  that run. The Hub event
  stream uses `grantView`. Rows with no remote scope (`local`, `public`)
  are not found for a token.
- **The Host socket** is refused to a token whose reach is not `all` (its
  ticket route is not a Hub row): such an app follows changes with
  `GET /api/v1/events`. An all-reach token's socket view is the identity.
- **The ceiling** travels on the run's request as `grantCeiling`, set by
  the Hub and by the chat routes from the caller's Grant (a client cannot
  send it: the route schema strips it), and is applied when the run is
  resolved, so a queued run, a run after a restart and a delegated task
  (which copies its parent's request) are all capped. A token made by
  another token takes the lower ceiling, no wider reach and no later expiry,
  and a token pairs only apps: a device's session has no Grant to bound
  it.
- **Flags**: `--name`, `--scopes`, `--reach all|own|<ids>`, `--ceiling`,
  `--origins`, `--expires`, on `dream-host token create` and
  `dream-host pair --app`; `token list` and `token revoke <id>`.
- **A pairing code carries a Grant** as `app` on the pairing request. The
  code redeems on the Remote listener's pairing route to
  `{ appToken, token }`, never a cookie.
- **Origins**: a cross-origin request on the Remote listener is let past
  the Host's own origin check only with a bearer App token, then refused
  unless that token names the origin; a preflight is answered for an
  origin some live token names. The local listener does the same for App
  tokens. Only an answer to a token its Grant let through allows the
  origin, never a public route's or an unknown token's, and an App token
  sent as a cookie is refused.
- **Revocation** closes a token's streams through `auth.track`, and a read
  that was waiting when its token was revoked (`runs.get` with `wait`) is
  answered 401, not with the run.

Excluded: OAuth; operating-system sandboxing of agents; teams or users.

Completion criteria:

- A token with `operate`, `own` and `auto-accept-edits` can create a
  Project and run in it; cannot list, read, follow or name any other
  Project, Chat, file or event; and cannot start a run above its ceiling,
  including through a delegated task.
- The same checks hold on the local listener, the Remote listener, the
  catalog channel and the Host socket.
- Revoking a token ends its open run stream and event stream at once.
- A cross-origin request with a token that names the origin succeeds; with
  one that does not, or with a cookie, it is refused.
- No route is reachable without a Grant check: a test fails when a
  registered route has none, as `assertRoutePolicy` does for scopes.
- Device sessions and the launch token behave as before.
- `docs/host-service.md` documents tokens, Grants and what reach does not
  protect.

Validation: `electron/api/hub/app-token-api.test.js` runs a real Host
with its Remote listener on a loopback port (`--remote-port`) and a fake
Provider that answers with the permission mode it was given, and checks
each case on both listeners: an `operate`/`own`/`auto-accept-edits` token
makes a Project by kind with its run, which runs at `auto-accept-edits`
when it asked for `full-access` and at `ask` when it asked for that; it
lists only its own Projects and chats; another Project, its files, chat,
run and run events are 404 and its secret is never in an answer; starting
a run in, writing to, removing from, stopping in or making a worktree of
another's work is 404, reusing another run's request id 409, a Project by
path 403, and a `manage` token of the same reach may read the Host
settings without their MCP secrets but not change them; the catalog route and the socket ticket are 403 and
`/api/host-info` 404. Its event stream carries its own Project and never
another's, live and replayed from a cursor. Another's waiting approval is
neither listed nor answered by it. A named reach lists its Project and cannot make one, or a worktree of it. An
all-reach `view` token reads everything and may take a socket ticket but
not start a run. Revoking a token ends its run stream and event stream
and leaves its waiting run to the operator. A browser token is answered
from its origin with that origin allowed, refused from another, and a
token naming no origin is refused from one; preflights follow the same
rule; a real device's cookie works same-origin and is refused
cross-origin; a token sent as a cookie is refused; a public route and an
unknown token are never answered with the origin allowed. A paired device (native, bearer) and the launch token reach every
Project, the catalog and the socket as before, and an all-reach `manage`
token may not pair a device. Tokens, their Grants and the Projects they
own survive a Host restart, with the ceiling still applied. The same file
covers expiry, a missing or unknown token (401 on both listeners), listing without the
secret, an app pairing redeemed to a token with no cookie, the command
line's `token create | list | revoke` and `pair --app`, and a worktree an
own-reach token makes being its own. `electron/api/host-routes.test.js`
checks every Route table row against a partial and a full reach: a Hub row
passes, any other is 403, a local or public row 404; and every Hub API
row is an Operation with a known `reach`. `electron/host/auth/host-auth.test.js`
covers the verifier at rest, revocation closing what the token holds,
expiry, the defaults, refused Grants, a token never exceeding its maker's
scope, reach, ceiling or expiry, and a token pairing only apps. `electron/api/chat/run-config.test.js` and
`run-scheduler.test.js` show the ceiling capping a run and a delegated
task carrying it. Device sessions and the launch token pass their existing
tests unchanged. Settings > Connections has the token list, create and
revoke (`app-tokens-section.tsx`); it was not exercised in a running app.
`pnpm check` passes.

Remaining/deferred:

- A token whose reach is `all` may use every route its scopes allow,
  terminals and Bots included, which its ceiling does not bound: a Bot it
  makes runs under the Bot's own permission limit. Documented in
  `docs/host-service.md`. Bounding those would mean classifying routes and
  socket channels by what they can run.
- An app pairing redeems only on the Remote listener, where pairing codes
  are entered; on this machine an app is given a token directly.
- A token with reach `own` cannot make a Project from a folder path
  (refused), so an app wanting an existing folder needs `all` or that
  Project named.
- App tokens have no idle expiry; an expiry is set at creation only.
- A `runs.get` that waits is answered 401 once its token is revoked, but
  only when the wait ends (up to 60 seconds); it is not cut short.
- Not shown end to end: an all-reach token's WebSocket on the Host socket
  (its view is the identity, and the socket's own tests cover the rest),
  and an own-reach token following a delegated chat (it is in the same
  Project, which the Hub checks).
- The launch token is compared with `===` on the local listener, as
  before this change.

## HUB-05: The MCP binding

Status: implemented (2026-12-05), but for a real agent CLI run (below).

Problem and trigger: a workflow tool or an agent outside Dream can only
drive a Host by writing an HTTP client. The Host already serves tools of
this shape to its own agents.

Scope: one endpoint on both listeners, built on
`electron/api/shared/mcp-handler.js`. Depends on HUB-03 and HUB-04.

- `/mcp` takes the same bearer credentials and Grant as HTTP.
- Every Operation marked for MCP is a tool with the Operation's input
  schema and a description written for a model. A tool the caller's Grant
  does not allow is not listed.
- The run tools wait: starting a run returns its id, and the tool that
  reads a run waits up to a stated time, so a client without streaming can
  follow one.
- The orchestration tools a turn gets (`delegate_task` and the rest) become
  the same Operations called with the turn's run token, whose Grant is its
  own Chat's descendants. Their names and behaviour for agents do not
  change.

Excluded: MCP resources and prompts; OAuth discovery.

Choices made (2026-12-05):

- **The endpoint** is `/api/v1/mcp`, not `/mcp`, for the reason HUB-03's
  paths are under `/api/v1/`: every guard, proxy and scope covers
  `/api/*`. It is a Hub row (`hub: true`, scope `view`), so every
  credential and Grant HTTP takes applies, and a token of partial reach
  may call it. Stateless, JSON answers (the SDK transport
  `mcp-handler.js` already used); a GET, which would open a stream, is
  answered 405, as the protocol allows.
- **Tools** are named for their Operation with `_` for `.` (`runs_start`):
  dots are not valid in every client's tool names. The input schema is the
  Operation's; an answer is its JSON as text, a refusal `{ error }` with
  `isError`, as the turn's tools already answered. View-scope tools say
  they only read (`readOnlyHint`).
- **One call path.** HTTP and MCP both call `invokeOperation`
  (`electron/api/hub/invoke.js`): the reach check, the Grant's context and
  the Operation. A tool is offered when `offersOperation` allows it: the
  caller's scope, `every` only to a Grant that reaches every Project, and
  `create`, or an Operation that `makesProject` (a worktree), only to one
  that may make Projects. The request goes to the SDK transport unread, so
  its own body limit holds. A browser app's preflight allows the MCP
  headers (`mcp-protocol-version`, `mcp-session-id`).
- **Waiting** is `runs_get`'s `wait` (up to 60 seconds), as over HTTP; no
  separate default for MCP, so both bindings answer the same input alike.
- **The turn's tools** are `TURN_OPERATIONS` in the same table
  (`electron/api/hub/operations.js`): `agents.capabilities`,
  `tasks.delegate`, `tasks.status`, `tasks.cancel`, with their tool names
  (`orchestration_capabilities`, `delegate_task`, `task_status`,
  `task_cancel`), schemas and descriptions unchanged. They have no HTTP
  row. The turn's token, scope and endpoint (`/api/mcp/orchestration`,
  and Codex's thread tools) are as before; its "Grant" is the turn: its
  Chat and the tasks it delegated, which is what the Operations check. A
  Bot's tools stay in the same scope, defined by `bot-tools.js`.

Completion criteria:

- An MCP client configured with only the endpoint and a token lists the
  tools, starts a run in a new Managed folder, waits, reads the answer and
  a file the agent wrote. Shown with a real agent CLI as the client, and
  recorded here.
- The HTTP and MCP bindings of one Operation return the same result for
  the same input, shown by one test over the table.
- A token's tool list changes with its scope.
- Delegation's existing tests pass with the tools served from the table,
  for each Provider that has MCP and for Codex's thread-scoped tools.

Validation: `electron/api/hub/hub-mcp.test.js` connects the MCP SDK's
own client (`@modelcontextprotocol/sdk`, Streamable HTTP) to a real Host
with only the endpoint and an App token: it lists the tools, starts a run
in a new Managed folder with `runs_start`, waits for it with `runs_get`,
reads its answer and the file the (fake) agent wrote with `files_read`,
lists only its own Project and is refused another's, and reads a refusal
as an error. A `view` token is offered no tool that changes anything, an
`own` token the run, file and Project tools, a token naming Projects no
`projects_create` or `worktrees_create`, and the launch token every tool
marked for MCP; a GET is 405 on both listeners. A tool not offered cannot
be called; a token's ceiling caps a run it starts over MCP on the Remote
listener; a manager of only some Projects reads the settings without
their MCP secrets, the launch token with them; an unknown token is 401 on
both listeners. One test over the table gives every MCP Operation a
sample input, query-coerced fields included (a new Operation without one
fails it), and, against a Hub that answers with what it was asked and its
context, shows HTTP and MCP making the same reach check and the same call
and answering alike, for the launch token and for an own-reach App
token. `operations.test.js` holds the turn's Operations to
their tool names, with no route. Delegation's tests
(`run-scheduler.test.js`: dedup, restart, scope and permissions, the
ceiling carried to a task; `codex-replay.test.js` and
`provider-session.test.js` for Codex's thread tools) pass with the tools
served from the table. `pnpm check` passes.

Remaining/deferred:

- **Not shown with a real agent CLI as the client.** That needs a live
  Host outside the tests and real model calls (and a Managed folder under
  the user's home), which this work did not run. The SDK's own client
  stands in. To show it: with a Host running, add the configuration in
  `docs/host-service.md` ("Over MCP") to an agent CLI and ask it to start a
  run and read the answer; record the result here.
- A Bot's tools are not Operations: they are a Bot turn's own, defined in
  `bot-tools.js`, and served beside the turn's Operations.
- The tools answer text JSON, without `structuredContent` or output
  schemas. An argument of the wrong type is refused by the MCP SDK before
  the Operation, as its own plain-text error, not `{ error }`.

## HUB-06: The Protocol package

Status: implemented 2026-12-06. Scope and choices agreed with the user on
2026-12-06 (the proposals: 1a, 2a, 3).

Problem and trigger: a client can only be built by importing the Host's
source by relative path, and one codec owns the client's saved state, the
wire shapes and the database rows together.

Background (verified 2026-12-05, by import, tests excluded):

- `src/` imports 38 modules from `electron/`: 18 of the 23 in
  `electron/shared/` (the persisted-state codec among them) and 20
  request-schema modules under `electron/api/` (all from
  `src/lib/api-client.ts`, type imports of zod schemas). It names
  `host/protocol.js`, `host/auth/scopes.js` and `route-supervisor.js` only
  in comments.
- `electron/shared/persisted-state-codec.js` (1,905 lines, 34 exports)
  imports `api/chat/mcp-servers.js`, `locales.js`, `sparkles-palettes.js`
  and `host-connections.js`. Twelve Host modules (eleven under
  `electron/host/`, plus `api/chat-folder-routes.js`) import it for
  `normalizeProjectPathKey`, `projectToCatalogRow`, `projectFromRow`,
  `chatToRow`, `chatFromRow` and `createChatConfig`, so the Host's import
  graph includes client-only modules (locales, palettes, saved host
  connections) today. Only `electron/persisted-state.js` (the
  workspace database, the desktop's) uses its workspace codec.
- The renderer and the desktop's main process share `desktop-channels.js`
  and `theme-preferences.js` (IPC contracts) and `routes-to-dial.js`; only
  the renderer imports `host-connections.js`, `locales.js` and
  `sparkles-palettes.js`; only the desktop's connection code imports
  `route-supervisor.js`. None of these is the Host's own.
  `host-verification.js` is imported by the desktop's connections,
  `host-connections.js` and `electron/host/daemon.js`.
- The packaged desktop runs `electron/**` unbundled from its asar
  (`build.files` in `package.json`); the Host runtime is one esbuild
  bundle (`scripts/build-host-runtime.mjs`); the renderer is Vite's build
  of `src/`. `pnpm-workspace.yaml` exists but lists no packages.
- `electron/host/remote-access/remote-access.js` imports
  `createVerifiedHttps` from `electron/connections/https-route.js` (the
  desktop's connection code) to check that its own address reaches it.

Scope: create `packages/protocol`, the Protocol, and make it the only code
`src/` and the Host both import; split the codec by owner. Turn the
repository into a pnpm workspace as far as these packages need. Change no
shape, route or behaviour.

Classification, by one test: do a Host and a client both need it to
interoperate? Verified against the importers above; this corrects the
outline where noted.

| Module (today) | Goes to | Why |
| --- | --- | --- |
| `shared/host-routes.js` | Protocol | the Route table; both sides |
| `host/protocol.js` | Protocol | protocol version, capabilities |
| `host/auth/scopes.js` | Protocol | scopes a client asks for |
| `shared/agent-turn-contract.js`, `tool-call.js` | Protocol | the turn stream both read |
| `shared/git-changes.js`, `bot-schedule-times.js` | Protocol | shapes both read |
| `shared/provider-capabilities.js`, `project-kinds.js` | Protocol | ids and kinds both name |
| `shared/model-selection.js`, `model-options.js` | Protocol | the Host resolves model choices with them (5 and 7 Host importers); the outline had them client-only |
| `shared/host-settings.js` | Protocol | the Host settings' shape |
| `shared/remote-access-view.js` | Protocol | how a client reads a Host's remote access status |
| `shared/host-proof.js` | Protocol | the Host signs, a client verifies |
| `shared/chat-permissions.js` | Protocol | permission modes both name |
| `api/**` request and response schemas `api-client.ts` imports, and the Operation table's schemas | Protocol | every route's request schema; handlers keep their code and import the schema |
| codec: `normalizeProjectPathKey`, `projectToCatalogRow`, `decodeCatalogEntries`, `createChatConfig` and the catalog entry normalizers | Protocol | catalog entries as they cross the wire |
| codec: `projectFromRow`, `chatToRow`, `chatFromRow` | Host (`electron/host/catalog-rows.js`) | database rows |
| codec: the persisted workspace (`encode`/`decodePersistedState`, `stateTo`/`FromConfig`, `workspaceRowsOf`, defaults, UI state) | the desktop's shared code (below) | the client's saved state |
| `shared/attachment-content.js` | Host | no client importer; the outline had it Protocol |
| `shared/host-verification.js` | Protocol | how a client checks that a Host is the one it expects and speaks a protocol it supports; pure (takes its fetch), imports only the Route table and `host/protocol.js`; the desktop's connections, saved host connections (renderer) and the Host's daemon use it |
| `shared/desktop-channels.js`, `theme-preferences.js`, `routes-to-dial.js` | the desktop's shared code | the renderer and the desktop's main process |
| `shared/locales.js`, `sparkles-palettes.js`, `host-connections.js` | the desktop's shared code | renderer only today; the workspace codec, which goes with them, also runs in the desktop's process |
| `shared/route-supervisor.js` | the desktop's shared code | the desktop's connection code only |

The desktop's shared code is what the renderer and the desktop's own
process share and no Host needs. Where it goes is open choice 1.

- `packages/protocol`: plain ES modules with JSDoc, as the Host is
  written; `zod` its only dependency. A boundary test fails on a Node
  built-in, a DOM global, React, or an import from outside the package.
- `remote-access.js` keeps checking its own address, through an HTTPS
  probe of the Host's own (`electron/host/remote-access/`), so the Host's
  import graph holds no desktop module.
- A test walks the Host's import graph from `electron/host/dream-host.js`
  and `electron/host/index.js` and fails on a module of the desktop's
  shared code or `src/`.

Open choices, with a proposal for each:

1. **Where the desktop's shared code goes.** (a) `packages/desktop-shared`,
   a second package the renderer and the desktop's process import;
   HUB-08 moves it into `apps/desktop`. (b) Leave it in `electron/shared/`
   and let `src/` import those modules only, relaxing the first criterion
   to "nothing but the desktop's shared code". Proposed: (a).
2. **How packages resolve.** (a) Workspace dependencies
   (`"@dream/protocol": "workspace:*"`), so the renderer, the desktop and
   the Host import `@dream/protocol/<module>`; the packaged desktop must
   then carry the linked package, which needs a packaged build to prove.
   (b) Relative imports from `electron/` and a Vite and TypeScript alias
   for `src/`, with `packages/**` added to `build.files`. Proposed: (a),
   falling back to (b) if electron-builder cannot carry the link.
3. **Package names**: `@dream/protocol` (and `@dream/desktop-shared`),
   private, version `0.0.0` until HUB-07 gives the Protocol a version.

Excluded: any change to a shape, route or behaviour; the Host package
(HUB-08); the Protocol lock (HUB-07).

Completion criteria:

- No file under `src/` imports from `electron/` except tests that start a
  Host, and nothing in the Host's import graph imports a client-only or
  desktop module, each enforced by a test.
- `packages/protocol` imports no Node built-in, no DOM global, no React and
  nothing from the repository outside itself, enforced by a boundary test.
- `electron/host/remote-access/remote-access.js` importing
  `electron/connections/https-route.js` is accounted for.
- `pnpm check` passes, the packaged desktop starts (`pnpm package:dir`,
  then the app opens a Project and runs a chat), and
  `scripts/build-host-runtime.mjs` produces a runtime whose
  `dream-host version` reports its migrations.

As built, where it differs from the table above:

- The catalog rows, both ways, are the Protocol's
  (`packages/protocol/src/catalog-entries.js`): a client writes rows
  (`projectToCatalogRow`, `chatToRow`, from `store/catalog-sync.ts`) and a
  Host answers with the entries it reads them back as (`projectFromRow`,
  `chatFromRow`), so neither direction is one side's. `createChatConfig`,
  `normalizeProjectPathKey`, `getProjectName`, `LOCAL_HOST_ID` and
  `getProjectHostId` go with them. `decodeCatalogEntries` stays with the
  workspace codec: it decodes entries into the client's own Project and
  chat types (UI state included).
- `sparkles-palettes.js` is the Protocol's: a chat row carries its
  palette name. The MCP server config repair (`normalizeMcpServer`,
  `normalizeMcpServerList`) moved from `api/chat/mcp-servers.js` to the
  Protocol's `mcp-servers.js`; the Host keeps the per-provider conversions.
- Request schemas defined inside route modules moved to
  `packages/protocol/src/schemas/` (bots, browser tool call, catalog with
  `CLIENT_ID_HEADER`, chat folders, chat stop, host directories, host
  settings, host socket, remote access, tool approvals), beside the schema
  modules moved whole. The Operation table split: definitions (name, route,
  scope, reach, MCP, description, input, output) are the Protocol's
  `hub-operations.js`; `electron/api/hub/operations.js` binds each to what
  it runs by name and refuses at load a definition with no run or a run
  with no definition. `TURN_OPERATIONS` stay the Host's.
- `BOT_PERMISSION_LIMITS` is now the Protocol's `CHAT_PERMISSION_MODES`
  (same values and order). `AiProvider`, `ModelSpeed`, `ReasoningEffort`,
  `ProjectReference` and `HostRefusal` are the Protocol's JSDoc types,
  which `src/types/ide.ts` re-exports; model-selection functions take the
  Protocol's `ModelSettings` (generic where they return settings).
- `refused` moved from the route supervisor to `host-verification.js`.
  `createVerifiedHttps` and `httpsOrigin` moved from
  `electron/connections/https-route.js` to `electron/host/verified-https.js`:
  remote access checks its own address with it, and the desktop's HTTPS
  route dials Hosts with it. The desktop depends on the Host, not the
  reverse.
- `electron/host/protocol.js` is `packages/protocol/src/host-protocol.js`;
  `host/auth/scopes.js` is the Protocol's `scopes.js`;
  `attachment-content.js` is `electron/api/chat/attachment-content.js`.
  `electron/shared/` is gone.
- The Protocol depends on `zod` and `croner` (`bot-schedule-times.js`
  reads a Bot's cron schedule), not on `zod` alone. Usage on a turn's
  message metadata is the Protocol's own `LanguageModelUsage` typedef, in
  the AI SDK's shape, so the Protocol does not depend on `ai`.
- `tsconfig.json` includes `packages/*/src/**/*.js`: TypeScript treats a
  file reached through a `node_modules` link as a library's and does not
  check it otherwise.
- Resolution (choice 2a): the root package depends on both packages with
  `workspace:*`. electron-builder 26.15's pnpm collector drops a workspace
  package that is listed twice under different relative links (deduped in
  `pnpm list`, then unresolved), so `@dream/desktop-shared` declares no
  dependency on the Protocol; it resolves it from the app that ships it,
  which declares it (said in its `package.json` description). Test files
  are kept out of the asar (`!node_modules/@dream/*/src/**/*.test.js`).

Validation (2026-12-06):

- `scripts/package-boundaries.test.js`: the Protocol imports no Node
  built-in (outside its tests), no React, nothing outside itself and no
  package it does not declare, and reads no Node or browser global; nothing
  under `src/` outside a test imports from `electron/`; the Host's import
  graph from `dream-host.js`, `host/index.js` and both state workers loads
  nothing from `src/`, the desktop's shared code, `electron/connections`,
  `electron/ssh` or the desktop's top-level modules, except the one named
  edge below.
- `pnpm check`: 282 files, 2208 tests passed.
- `node scripts/build-host-runtime.mjs --out <temp>`: built; its
  `dream-host version` reported protocol 1, the capabilities and 20
  migrations.
- Packaged desktop (`electron-builder --dir` into a temporary folder;
  `release/win-unpacked` was held by the running app): the asar carries
  `node_modules/@dream/protocol` and `@dream/desktop-shared` and no test
  file. Started with its own `DREAM_DB_PATH`, it opened its window and
  started its detached Host (Electron as Node, from the asar), which
  answered `GET /api/v1/host` and `/api/v1/models`. `POST /api/v1/runs`
  (a new standalone chat's Project, Claude Haiku, "reply pong") finished
  with "pong" in 4 seconds; closing the window stopped the Host.

Remaining/deferred:

- **The shared database module loads the workspace codec.**
  `electron/persisted-state.js` holds the desktop's workspace rows beside
  the Host's catalog, and opening a database imports a legacy `app_state`
  blob through the workspace codec, so the Host's import graph reaches
  `@dream/desktop-shared/persisted-state-codec.js` (and through it locales
  and saved host connections) by that one edge, which the boundary test
  allows by name. It goes with HUB-08's storage engine that knows no
  tables.
- `@dream/desktop-shared` refers to `src/types/ide.ts` in JSDoc types; the
  boundary rule applies to the Protocol only.
- The packaged app's window was not driven (opening a Project through the
  UI); the run went through the Hub API of the same packaged Host.

## HUB-07: A Protocol that can change safely

Status: implemented 2026-12-06 (detailed the same day; the choices are the
recommended ones, as the user agreed on 2026-12-06)

Problem and trigger: nothing detects a contract change and no client has met
a Host of another version. Apps written against the Hub API need it to hold.

Background (verified 2026-12-06):

- `src/lib/api-client.ts` declares 45 response types (lines 174 to 622) and
  imports 35 more from `src/types/ide.ts` and
  `src/components/ide/ide-types.ts`. Those 35 and what they use are 54
  types, about 460 lines, that reach outside the two files only for
  `AiProvider`, `ModelSpeed`, `ReasoningEffort`, `ModelOption` (all the
  Protocol's) and two library types: `FileDiffMetadata` from
  `@pierre/diffs` (`ProjectGitDiffResponse.parsedDiff`, which the Host makes
  with that library) and `UIMessage` from `ai` (`TranscriptPage`).
- The Host publishes nine catalog event kinds (`electron/host/catalog.js`,
  `electron/host/index.js`): `changes`, `queue`, `transcript`, `turn`,
  `approval`, `bots`, `botSchedules`, `botNotifications`, `hostSettings`.
  The client types an event as `{ kind: string; [key: string]: unknown }`
  (`src/lib/catalog-events.ts`) and hands every kind to its listeners.
- The host socket has four channels, each named twice (a constant in the
  Host's module and another in the client's): `terminal` (to the client
  `data`, `status`; to the Host `input`, `resize`, `ack`, `discover`),
  `catalog` (`event`, `reset`), `browser` (`call`; `projects`, `result`,
  `error`), `host` (`resume`). The messages are untyped on both sides.
- Every zod schema the Protocol exports (136, Operation inputs and outputs
  included) converts with `z.toJSONSchema`.
- `assertRuntimeCompatible` (`electron/host/runtime-contract.js`) lost its
  only caller when service updates were removed (0be15ac4, 2026-10-30).
  `runtimeContract` is still printed by `dream-host version`.
- The desktop edge (`electron/desktop-host.js`, `listen`) registers its
  routes inline; no test compares them with the route table.
- "Preview" is said only in this document: no code or user document marks
  the Hub API as one.

Scope: `packages/protocol`, `src/lib/api-client.ts`, the catalog channel,
the host socket.

- **Response types in the Protocol.** The route responses `api-client.ts`
  declares or imports move to `packages/protocol/src/types/`, a TypeScript
  file per area, types only. `src/types/ide.ts` and `ide-types.ts`
  re-export the ones the UI uses by name. A response carrying a library's
  shape takes it as a type parameter (`ProjectGitDiffResponse<ParsedDiff>`,
  `TranscriptPage<Message>`), which the client fills in, so the Protocol
  depends on neither library.
- **Typed events and socket messages.** `CATALOG_EVENT_KINDS` and
  `HOST_SOCKET_MESSAGES` (each channel's name and the message types each
  side sends) are the Protocol's, and the Host and client use them in place
  of their own constants. Each event kind and socket message has a type.
  The Host refuses to publish an event kind the Protocol does not list.
- **The Protocol lock.** `packages/protocol/protocol-lock.json`, generated
  by `pnpm protocol:lock` (`scripts/protocol-lock.mjs`) and committed. It
  holds the protocol version and capabilities; every row of the route
  table; every Operation's binding, scope, reach and input and output JSON
  Schema; every request schema the Protocol exports, as JSON Schema; the
  event kinds; the socket messages; and every type in `types/`, printed
  without comments. Descriptions are not in it.
- **What a change needs.** Comparing the lock with the code sorts each
  difference:
  - *refused*: a Hub API row or Operation removed, or changed other than by
    accepting more (an optional input field gained, an input field no
    longer required), answering more (an output field gained, or always
    sent where it was optional) or being offered over MCP too. Never
    written; the change needs a new Operation (or a `/v2`).
  - *additive* (an older peer can ignore it): something added; a request
    schema or Operation gaining optional input or output. Needs a
    capability the lock does not have yet, or a raised
    `HOST_PROTOCOL_VERSION`.
  - *breaking*: anything removed or otherwise changed outside the Hub API,
    a capability dropped. Needs a raised `HOST_PROTOCOL_VERSION`.
  - A type's text changing is either; it needs a new capability or a raised
    version, and the person who changes it says which by doing one.
  `scripts/protocol-lock.test.js` fails while the lock differs from the
  code, listing each difference, its sort and what to do. The script
  refuses to write a lock whose differences are not covered.
- **Clients ignore what they do not know.** The catalog client delivers
  only the kinds it knows and still advances its cursor past the others;
  socket channels drop a message type they do not know; decoding a
  response keeps the fields it knows. Project kinds already do (HUB-01).
- **The Hub API stops being preview**: GLOSSARY.md states the `/v1` rule
  the lock enforces.
- The desktop edge's routes come from one exported function, and a test
  holds them to the route table and the edge's forwarding row.
- `assertRuntimeCompatible` is deleted: its only caller was the service
  updater, removed on 2026-10-30 (0be15ac4), and nothing replaces a runtime
  unattended any more. What it guarded (a protocol an older peer cannot
  use) is now caught before release by the lock. `runtimeContract` stays
  for `dream-host version`.

Choices made (recommended, agreed):

1. Types as `.ts` files, not `.d.ts`: `skipLibCheck` would leave a `.d.ts`
   unchecked. They are imported with `import type` only and never loaded.
2. Library shapes as type parameters, not Protocol dependencies.
3. The lock is JSON beside the package, with one script to write it and a
   test to check it, rather than a snapshot test: the update has a rule to
   enforce, which a snapshot cannot.

Excluded: running the previous release's client against the current Host in
CI (Deferred); checking the Host's JavaScript handlers against the response
types (`electron/` is not type-checked; recorded in the backlog).

Completion criteria:

- Changing a route's path, a request field, an Operation's output or an
  event kind without updating the lock fails `pnpm check` and says what to
  decide. A removal from `/v1` is refused outright.
- `api-client.ts` declares no response type of its own.
- Tests show a client ignoring an unknown event kind and response field.
- The two backlog items this closes are removed from `backlog.md`.
- `assertRuntimeCompatible` has a caller or is deleted, with the reason
  here.

As built, where it differs from the scope above:

- The types are `packages/protocol/src/types/*.ts`, one file per area
  (bots, catalog, catalog events, checkpoints, host, host directories,
  host settings, host socket, Hub, JSON, MCP servers, project files,
  project git, providers, remote access, skills, terminals): 101 types moved
  from `api-client.ts`, `src/types/ide.ts` and `ide-types.ts`, and the
  terminal events beside them. The two files re-export the names the UI
  imports, `ProjectGitDiffResponse` and `CheckpointDiffResponse` as their
  Protocol types with `@pierre/diffs`' `FileDiffMetadata`. A terminal
  status's `signal` is a string (it was Node's signal type).
- `json.d.ts` became `types/json.ts` for the same reason as choice 1.
- The Protocol's `CatalogQueueEvent.chatIds` is optional: older Hosts send
  only `chatId`, and the client already handled that.
- The channel constants each side kept (`TERMINAL_CHANNEL`,
  `CATALOG_CHANNEL`, `BROWSER_CHANNEL`, `HOST_CHANNEL`) are the Protocol's;
  the Host's and the client's modules re-export them under the same names.
- The lock is excluded from Biome: it is generated, and Biome's JSON layout
  differs from the script's. The test compares meaning, not text.
- The lock keys routes by method and path, not by their names in the table:
  a name is not on the wire, so renaming one is no change.
- The response of every route is one interface, `RouteResponses<Message,
  ParsedDiff>` (`types/routes.ts`), keyed by the route's name in the table;
  `api-client.ts` reads each route's response from it, with `UIMessage` and
  `FileDiffMetadata` as the parameters. The 29 shapes `api-client.ts` wrote
  inline are there too, so they are in the lock.
- Comparing JSON Schemas follows required-ness as well as fields: an input
  field no longer required is additive, newly required refused; an output
  field always sent is additive, no longer always sent refused. An object
  that refuses unknown fields (`additionalProperties: false`, or a record)
  gaining one is refused as input, since an older Host would reject it.
- The lock records the zod and TypeScript versions that described it
  (`describedWith`). After either is upgraded the test fails with what
  changed, and `pnpm protocol:lock --tooling` rewrites the lock once a
  person has confirmed that the differences are only the tools' wording.
- The lock holds every type in `types/`, exported or not.
- The channel code sends typed messages: the host socket client's `send`
  takes the Protocol's `HostSocketToHost`, and the terminal channel
  narrows what it receives with checks on each field rather than casts.
  The Host's channel table and the remote socket policy use the Protocol's
  channel constants.
- Of ARC17-14: response shapes are the Protocol's now; which listener
  serves a route was already the table's `remote`, which
  `electron/api/host-routes.test.js` holds both listeners to; the desktop
  edge's routes are `registerEdgeRoutes` (`electron/desktop-host.js`), held
  to the table by a test there. What is left (the Host's JavaScript handlers
  are not checked against the response types) is a narrower backlog item.

Validation (2026-12-06):

- Gemini 4 Neon High reviewed the work. Its findings, all addressed: the
  required-ness of fields was not compared; 29 inline response shapes
  escaped the lock; strict objects and records gaining a field; socket
  types unused by the channel code; the MCP flag's rule; the edge test
  passing on the token check alone; non-exported types missing from the
  lock; a wrong comment; channel names still written out.
- `scripts/protocol-lock.test.js` (19 tests): the committed lock matches
  the code;
  removing a Hub API Operation or route is refused even with a raised
  version; an Operation gaining optional input and any output is additive
  and needs a new capability; gaining required input, losing output,
  retyping a field or changing a status is refused; moving a route outside
  the Hub API needs a raised version; a request schema gaining an optional
  field is additive and losing one breaking; event kinds and capabilities
  likewise; a type's text changing takes a capability or a version;
  offering an Operation over MCP is additive and withdrawing it refused;
  socket messages added or removed; a zod or TypeScript upgrade needs
  `--tooling`; dropping a capability or lowering the version is not
  covered. JSON Schema comparison follows nested objects and arrays,
  required-ness both ways, and strict objects and records.
- `src/lib/api-client.test.ts`: every route's response type is the
  Protocol's `RouteResponses` entry (a type test).
- By hand: moving `hostInfo`'s path failed the test with "breaking ... Raise
  HOST_PROTOCOL_VERSION"; renaming an output field of `projects.remove`
  failed it with "refused", and `pnpm protocol:lock` refused to write.
- `src/lib/catalog-events.test.ts`: an unknown kind (and an event with no
  kind) moves the cursor and reaches no listener; the Protocol's kind list
  and its event types name the same kinds (a type test, which fails when one
  is dropped). `src/lib/host-socket.test.ts`: the same for each channel's
  messages, both directions.
- `electron/api/host-socket/catalog-events.test.js`: the Host refuses to
  publish a kind the Protocol does not list, and sends nothing.
- `persisted-state-codec.test.js`: a Project and a chat carrying a field a
  newer Host added decode to the same entries as without it.
- `electron/api/host-routes.test.js`: the desktop edge serves only rows of
  the route table and its forwarding row, which is registered besides the
  token check.
- `pnpm check` passed: 283 files, 2,235 tests.
- The Host runtime built with `scripts/build-host-runtime.mjs` started on a
  temporary home; `events.subscribe` streamed a `reset` and then a
  `changes` event in the Protocol's shape when `projects.create` made a
  Managed folder, which `projects.remove` then removed. `vite build`
  succeeded. The packaged desktop was not started: the edge's `listen` is
  exercised by `electron/desktop-host.test.js`, which starts a real Host.

Remaining/deferred:

- The Host's handlers are not checked against the response types (backlog).
- The JSDoc types in the Protocol's `.js` files (catalog entries, model
  settings, the turn contract) are not in the lock; only `types/` is.

## HUB-08: The Host package

Status: implemented 2026-12-06 (detailed the same day; the choices are the
recommended ones, as the user agreed on 2026-12-06). CI and the macOS and
Linux packaged runs were not run.

Problem and trigger: the Host is `electron/host` and `electron/api` inside
the desktop's package, with its version, its dependency list and its
storage code shared.

Background (verified 2026-12-06):

- The Host's import graph (from `electron/host/index.js` and
  `dream-host.js`) is 224 files. Outside `electron/host` and
  `electron/api` it reaches eight modules at the top of `electron/`
  (`persisted-state.js`, `process-sessions.js`, `process-tree.js`,
  `state-read-pool.js`, `state-save-queue.js`, `state-writes.js`,
  `terminal-output.js`, `terminal-shells.js`), the two worker files by URL,
  `electron/drizzle/`, the Protocol, and the desktop's codec
  (`persisted-state.js` → `@dream/desktop-shared/persisted-state-codec.js`,
  the one edge `scripts/package-boundaries.test.js` allows), through which
  `host-connections.js`, `locales.js` and `routes-to-dial.js` too.
- That edge exists for one thing: `persisted-state.js` imports a
  pre-relational state blob (`app_state`) the first time it opens a file
  holding one, splitting it into catalog and workspace with the codec.
- There are already two database files: the Host's `dream.db` (its
  catalog) and the desktop's `dream.workspace.db` (`workspace-database.js`),
  one schema and one migration set for both, each file with one writer.
  When the workspace could not be moved out, the desktop's save queue
  writes both into `dream.db` and an in-process Host shares it.
- `state-writes.js` names every write, the Host's thirteen and the
  desktop's two (`workspace-changes`, `config`); the save worker runs any
  of them and also answers `load-workspace`. The read worker serves
  `catalogReads` (`host/catalog-store.js`).
- The desktop imports from `electron/host` and `electron/api` in nine
  modules (`main.js`, `desktop-host.js`, `desktop-launch.js`,
  `desktop-tray.js`, `api-server.js`, `persisted-state.js`,
  `state-writes.js`, the read worker, and the SSH and connection code for
  `session-token.js` and `verified-https.js`), 30 names in all. Two Host
  tests import the desktop (`api/host-routes.test.js` and
  `host/home-host.test.js`, both `desktop-host.js`).
- The version is the root `package.json`'s, for the desktop and the Host
  alike: the runtime has it built in as `__DREAM_HOST_VERSION__`, a
  checkout reads `../../package.json`. Over SSH the desktop installs
  `runtimeVersion`, its own version, from the release `v<version>`
  (`ssh/host-install.js`), as do `install-host.sh`, `install-host.ps1` and
  the npm launcher (`scripts/build-host-installers.mjs`). A desktop
  replaces a leftover desktop-owned Host whose version differs from its
  own (`desktop-host.js`).
- `scripts/build-host-runtime.mjs` bundles the Host and its two workers,
  copies `electron/drizzle/`, the browser client from `dist/` and node-pty.
  The release workflow builds and smoke-tests it on four targets and
  publishes everything to the one release of the tag.
- `tsconfig.json` type-checks `packages/*/src/**/*.js` but excludes
  `electron/`; the Host's JavaScript has never been type-checked.

Scope: `packages/host`, the storage modules, the desktop's imports of the
Host, the runtime build, the installers and the release workflow.

- **The package.** `packages/host` (`@dream/host`): `package.json` with its
  own version, the `dream-host` bin, and the dependencies its code imports
  and nothing else. `electron/host` and `electron/api` move to
  `packages/host/src/host` and `src/api`, the Host modules at the top of
  `electron/` to `src/` (the storage ones into the engine), the migrations
  and their schema to
  `src/drizzle` and `src/db`. Their tests move with them.
- **The storage engine** (`packages/host/src/storage/`): opening a
  database and migrating it from a migration folder it is given, the save
  queue and its worker, the read pool and its workers, and the State lock.
  It names no table. A queue or pool is created with the modules whose
  writes or reads it runs (by URL, since its workers load them); the Host
  registers the catalog's (`host/state-writes.js`, `catalogReads`), the
  desktop the workspace's (`electron/workspace-state.js`), and the desktop
  registers both on the one queue while its workspace shares `dream.db`.
  Both database files keep their migration history.
- **The legacy import** moves to the desktop: at startup, before any
  writer opens `dream.db` and while nothing holds its State lock, the
  desktop imports a pre-relational blob it finds there, the catalog half
  through the Host's own writes. The Host no longer reads the codec.
- **The public entry.** The package's `exports` are `.` (`src/index.js`),
  `./storage` and `./package.json`: what the desktop uses of the Host is
  named there, and Node refuses any other path into the package.
- **The Host's version.** The Host reports its package's version; the
  runtime build, the archives (`dream-host-<hostVersion>-<os>-<arch>`),
  the installers and the npm launcher take it. The desktop pins the Host
  version it ships (`@dream/host/package.json`) as `runtimeVersion`, and
  replaces a leftover desktop-owned Host whose version is not that one.
- **Where a Host version is published.** A Host version's runtimes,
  `SHA256SUMS`, installers and launcher are published once, to the release
  `host-v<hostVersion>`; the desktop, the installers and the launcher
  download from there. The release workflow publishes a Host version only
  if that release does not exist yet, so a desktop release that ships the
  same Host version leaves the published runtimes untouched. Releases
  published before this keep their place.

Known hazards: electron-builder's `files` and `asarUnpack` globs; starting
`dream-host.js` with `ELECTRON_RUN_AS_NODE` from the packaged app; the path
switch on `__DREAM_HOST_VERSION__`; `tsconfig.json` excluding `electron`;
vitest's include globs; the smoke test in
`.github/workflows/package-installers.yml`.

Choices made (recommended, agreed):

1. The desktop stays where it is; `apps/desktop` comes with HUB-11, which
   moves the shell there anyway. Moving `src/`, `electron/`, the Vite and
   builder config twice would be churn with no behaviour behind it.
2. `packages/host/src` keeps `electron/`'s shape (`host/`, `api/`, the
   modules beside them), so the 224 files' relative imports between them
   do not change; only the State lock moves, into the engine.
3. The Host's code stays out of `tsc`, as `electron/` was: type-checking
   it is its own piece of work (backlog).
4. A Host version is released under its own tag, `host-v<hostVersion>`,
   rather than inside each desktop release, so a Host-only change needs
   no desktop release and two desktop releases share one runtime.
5. The browser client stays inside the runtime; the runtime build is given
   it (`--client <dir>`) rather than reading `dist/` itself.

Excluded: splitting the shared migration set; retiring in-process Host
mode; moving the desktop to `apps/desktop` (HUB-11); type-checking the
Host's JavaScript (backlog); `ssh/host-install.js` and the installers
moving into the Host package.

Completion criteria:

- `packages/host` builds, tests and produces its runtime with no file from
  `electron/` or `src/`, and lists no renderer or Electron dependency; the
  boundary test holds its whole import graph to that.
- A desktop built at this commit works with a Host runtime built before a
  Host-only version bump.
- Packaged desktop on Windows: first start, detached Host, reuse, stop at
  quit. macOS and Linux recorded as run or not run.
- The CI smoke test passes for each runtime target.

As built:

- **The package.** `packages/host` (`@dream/host`, version 0.38.0, the
  version the Host had) with the `dream-host` bin. Moved:
  `electron/host` to `src/host`, `electron/api` to `src/api`,
  `process-sessions.js`, `process-tree.js`, `terminal-output.js` and
  `terminal-shells.js` to `src/`, `electron/drizzle` and `electron/db` to
  `src/drizzle` and `src/db`, and the runtime build to
  `packages/host/scripts/build-runtime.mjs`, which requires `--client
  <dir>`. The root `package.json` declares `@dream/host` and keeps
  `pnpm host`.
- **The storage engine** (`src/storage/`): `database.js` opens a file,
  migrates it from the folder its opener gives and writes only the
  migration bookkeeping; `save-queue.js` and `save-worker.js`,
  `read-pool.js` and `read-worker.js`; `state-writes.js` (a write set is
  `{ writes, reads? }`; combining sets refuses a name two of them use);
  `state-lock.js`. A queue is `createStateSaveQueue({ databasePath,
  migrationsFolder, worker, writeSets })`, and its `read(name)` replaced
  `loadWorkspace`.
- **The Host's side.** `persisted-state.js` is the Host's file and
  `STATE_MIGRATIONS_FOLDER`; `host/state-writes.js` holds the thirteen
  catalog writes as `catalogWriteSet`; `host/catalog-save-worker.js` and
  `host/catalog-read-worker.js` are its worker entries;
  `host/catalog-storage.js` creates its queue and pool.
- **A third public entry, `@dream/host/state`** (`src/state.js`): the
  database path, the migrations folder, `CATALOG_READS` and
  `CATALOG_WRITE_SET`. The desktop's save worker registers the catalog's
  writes while its workspace shares `dream.db`, and importing `@dream/host`
  there would load the whole Host into the worker.
- **The desktop's side.** `electron/workspace-state.js` (the workspace and
  config writes as `workspaceWriteSet`, `createWorkspaceSaveQueue({
  withCatalog })`, the config helpers and `importLegacyStateDatabase`) and
  `electron/workspace-save-worker.js`. `desktop-launch.js` imports a
  legacy blob before `prepareWorkspaceDatabase`: decided on a read-only
  look, then done holding the file's State lock, and skipped when a Host
  holds it; a file with nothing to import is not opened to write. The two Host tests that started the desktop's edge moved to
  `electron/desktop-edge.test.js` and `electron/home-host.test.js`.
- **The version.** `HOST_VERSION` (`src/index.js`) is the runtime's
  built-in version or the package's. The desktop passes it to its home host
  attachment (a leftover desktop-owned Host of another version is replaced:
  "Replacing the desktop's host of version …") and, packaged, as the
  `runtimeVersion` it installs over SSH; the desktop's own version is no
  longer read for either.
- **Releases.** `runtimeReleaseUrl(version)` (`ssh/host-install.js`), the
  installers, `install-host.ps1` and the npm launcher download from
  `host-v<version>`. The workflow reads the Host's version, builds the
  installers with it, and publishes `host-v<version>` (runtimes,
  `SHA256SUMS`, installers, tagged at the commit that built them; a
  prerelease when the version has a `-`, never "latest") unless it is
  already published: it is filled as a draft and published once every
  asset is on it, so a failed run can be re-run. The npm launcher is
  published unless npm has that version. A desktop release no longer
  carries the runtimes.
- **Boundaries.** `scripts/package-boundaries.test.js` has "the Host": its
  whole graph from `dream-host.js`, its three public entries and its two
  worker entries loads only itself, the Protocol and its declared
  dependencies; it declares no renderer or Electron package; `electron/`,
  `src/` and `scripts/` use only its public entries. `tsconfig.json`
  excludes `packages/host`.
- **The Host does not declare `@dream/protocol`**, which differs from the
  scope's "the dependencies its code imports". electron-builder 26.15.3's
  pnpm collector drops a workspace package that another workspace package
  declares as well: pnpm 12 lists the app's reference as a deduplicated
  `link:packages/protocol` and the collector, having recorded the Host's
  as `link:../protocol`, cannot resolve it. The first packaged build
  shipped without the Protocol and its main process could not load. The
  Host now imports the Protocol that what ships it provides, as
  `@dream/desktop-shared` does: the desktop declares it, the runtime build
  bundles it. The afterPack hook (`scripts/prune-packaged-app.cjs`) fails a
  build whose asar lacks a workspace package the app declares.
- **Undeclared names are lint errors** in `electron/`, `packages/` and
  `scripts/` JavaScript (`biome.json`, `__DREAM_HOST_VERSION__` declared),
  since neither is type-checked: splitting the state module had lost
  `randomUUID`'s import, which only the packaged run showed (a test now
  creates an install id). The packaged app leaves out
  `packages/host/scripts`.

Validation:

- `pnpm check` passed: 284 files, 2,240 tests (one run failed
  `renderer-server.test.js` on a port `fetch` refuses; it passed three
  reruns, see Remaining).
- The runtime built from the package (`build-runtime.mjs --client dist
  --archive`, win32-x64) passed the release workflow's smoke steps on a
  temporary home: `version` (20 migrations), `ensure`, `catalog/changes`,
  `catalog`, `terminal-start` (pty), and a clean `stop`.
- Host-only bump: with `packages/host` at 0.38.1 (not committed), the
  checkout's `createHomeHostAttachment` (pinning 0.38.1) attached to a
  0.38.0 runtime the user had started on its data, served `catalog`
  through its edge and left that Host running at close; it replaced a
  desktop-owned 0.38.0 leftover with its own Host and stopped that one at
  close.
- Packaged desktop on Windows (`electron-builder --dir` into a temporary
  folder, its own `DREAM_DB_PATH`, the data directory as in HUB-06): the
  asar carries `@dream/host` (258 files, no test, 20 migrations),
  `@dream/protocol` and `@dream/desktop-shared`. First start started its
  detached Host from the asar with Electron as Node, which answered
  `GET /api/v1/host` (0.38.0, owner `desktop`), a catalog write and a pty
  terminal; closing the window stopped it. Reuse: a desktop-owned Host of
  the same version left on its data was attached to and stopped at quit;
  a Host started with `dream-host ensure` was attached to and still ran
  after quit. macOS and Linux: not run.
- The CI smoke test: not run (it runs on a pushed tag).

Remaining/deferred:

- The CI smoke test on the four runtime targets and the macOS and Linux
  packaged runs. Until the first `host-v0.38.0` release is published, a
  packaged desktop of this commit has no runtime to install over SSH; the
  release workflow publishes it with the next release.
- Choice 4's "a Host-only change needs no desktop release" is half done:
  a Host version has its own release, but the workflow runs on desktop
  tags (`v*`) only, so a new Host version is published by the next desktop
  release. A `host-v*` trigger that builds and publishes only the Host is
  deferred (backlog).
- Type-checking the Host's JavaScript (backlog).
- Declaring `@dream/protocol` in `@dream/host` once electron-builder
  resolves a deduplicated workspace link (backlog).
- `electron/renderer-server.test.js` takes a random port from `get-port`,
  which can be one `fetch` refuses ("bad port") (backlog).

## HUB-09: View and panel registries

Status: proposed

See [Dream workspaces, starting with Bots](agent-workspaces.md) for the
proposed first use of this work after the original Bots feature was removed.
AW-02 covers the switcher and view integration. Track the remaining registry
criteria here. Use the native desktop modes in Recovery for client checks.

Problem and trigger: each view is written into the shell by hand. Adding one
changes the switcher, the shell, the header, `code-workspace.tsx`, the
right-panel views and the panel actions.

Scope: `src/components/ide/` in place, no file moves. Depends on nothing.

- A view registry of View definitions (the kinds a view owns, its switcher
  entry, sidebar, main area, panels, settings sections, shortcuts). The
  shell, the View switcher, the header and the status dots read it.
- A panel registry for the right panel. `right-panel-views.tsx` renders from
  it and a View definition names the panels it offers.
- Chats, Bots and Code are three entries; `code-workspace.tsx` stops
  branching on kind.
- Remove `workspaces/registry.ts` and the persisted `appView` field, or make
  them this registry.

Excluded: moving files; a setting to turn views off; any visual change.

Completion criteria:

- No file outside a view's own folder and the registry reads a Project's
  kind. The sixteen files are each accounted for.
- A throwaway fourth view registered in a test renders with no edit to the
  shell, the switcher or another view.
- The three views look and behave as before in both themes, checked with
  the fixtures in `docs/development-tools.md`.

Validation: not started.

Remaining/deferred: none yet.

## HUB-10: The Client SDK

Status: proposed

Problem and trigger: reaching a Host from TypeScript requires Dream's store.

Scope: `packages/client` from the UI-free modules (`src/lib/connections/*`,
`api-client.ts`, `host-socket.ts`, `catalog-events.ts`, `chat-queue.ts`,
`chat/turn-following.ts`, `chat/turn-stream-cache.ts`), typed over the Hub
API. Depends on HUB-06.

- A platform adapter supplies storage, `fetch`, the socket and the
  credential, with a Node case.
- A headless chat session on `AbstractChat` from `ai`, with what
  `chat-runtime.ts` takes from the store passed in.
- After HUB-03 much of `chat-runtime.ts` and `chat-submission.ts` is gone;
  what remains is following a run and resuming it.

Completion criteria:

- A Node test importing only `packages/client` and `packages/protocol`
  authenticates with an App token, starts a run, loses and resumes the
  connection mid-turn, and reads the result.
- The package imports no `react`, `next-intl`, `sonner` or component,
  enforced by the boundary test.
- Each client targets one endpoint. Check native desktop continuity in
  Local and External modes and the independent app’s scoped access.

Validation: not started.

Remaining/deferred: none yet.

## HUB-11: View packages and a store per owner

Status: proposed

Problem and trigger: after HUB-09 a view is a table entry, but its code
shares a folder and a store with every other view.

Scope: shared React code to `packages/ui`, the three views to `views/*`, the
shell to `apps/desktop`. Depends on HUB-09 and HUB-10.

- `IdeState` keeps what every view needs. Terminals, git writes, worktrees,
  the browser, the stash and Bot state move to the package that owns them.
- Project runtime state and the save scheduler's slices accept
  registrations.
- Messages are split per package; views load lazily.

Completion criteria:

- A boundary test enforces: no view imports another view, the Host or the
  shell.
- Removing one view's package and registry line leaves a shell that builds
  and runs.
- The in-app checks of HUB-09 pass on the desktop and the Browser client.

Validation: not started.

Remaining/deferred: none yet.

## HUB-12: A fourth view, built from outside

Status: proposed

Problem and trigger: only building a new view tests the claim that one needs
no change to the Host, the Protocol, the shell or another view.

Scope: `views/images`: Projects of kind `images` with a Managed folder, the
shared chat panel and a gallery of the folder's image files.

Excluded: choosing an image generation tool.

Completion criteria:

- The change touches only `views/images/`, one registry line and lockfiles.
  Anything else it needed is recorded here as a finding against an earlier
  candidate.
- Creating an images Project, sending a message and seeing a file the agent
  wrote works on the desktop and in the Browser client.
- An older desktop on the same Host neither shows nor damages the Project.

Validation: not started.

Remaining/deferred: an images view now exists inside Dream
([AW-03](agent-workspaces.md#aw-03-imagine)). It needed Host, Protocol, shell
and transcript changes, so this candidate needs a different view as its test.

## Deferred

Not candidates. Each needs its own specification.

- **OAuth** for MCP clients that require discovery (D5).
- **Webhooks** for run endings and approvals, for workflows that cannot hold
  a connection.
- **Sandboxing** an app's agents beyond the permission ceiling (D4).
- **Host-reported Providers.** The five ids are an enum in six schema files.
- **Generated files outside the Project.** A Session file outside the
  Project folder has no route a remote client can read it through.
- **File change events.** There is no filesystem watcher (backlog).
- **Client-supplied tools.** The browser relay generalized, so an app can
  offer its own tools to a turn over its connection.
- **Direct model endpoints** for images, video or audio (D6).
- **A second repository** for the Host; publishing the Protocol and Client
  SDK to npm (D7).
- **Views loaded at run time** or written by third parties (D8).
- **Retiring in-process Host mode**; **splitting the migration set**.
- **Running the previous release's client against the current Host** in CI.

## Recovery

Direction change (2026-12-27). Follow [One Host per Dream client](../../desktop-connections.md)
before resuming client work. Keep the Hub API, MCP and independent Host.
Plan HUB-10 around one endpoint per client. The desktop runs against
Local or one direct External Host until restart. Retire the standalone
browser IDE and replace its validation cases with native clients in both
modes. New apps can use the Host without registering a view in the IDE.

Task: docs/architecture/tasks/host-hub.md
Status: HUB-01 to HUB-08 implemented. On 2026-12-06 the user agreed
HUB-06's proposals and asked to finish the remaining candidates on the
recommended choices: each later candidate is still detailed here before it
starts, with its choices recorded, and work stops only where a criterion
cannot be met as written or a stored format an older peer reads would change
Remaining: every criterion of HUB-09 to HUB-12; HUB-05's real agent CLI
run over MCP; HUB-08's CI and macOS and Linux runs; the deferred items
under HUB-02 to HUB-08
Validation: HUB-01 to HUB-08 as recorded under them; `pnpm check` passed
Constraints: the Host handles all complexity of models, skills, worktrees,
MCP and remote access; a new app or workflow points at the Host and writes
none of it; the communication and auth model must be concrete
