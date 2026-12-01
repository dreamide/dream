# Remove Cursor support

## RC-01: Remove the Cursor provider and Cursor integrations

Status: done

Problem and trigger: Cursor became Grok Build (grok.com/news/cursor-is-now-grok-build,
2026-11-30). The Cursor Agent CLI's stored logins stopped working
(`agent status` says logged in, `agent models` says authentication required),
so the Cursor provider card shows "Unable to fetch models." The user decided
to remove Cursor support rather than repair it.

Scope (agreed with the user):

- Remove the `cursor` agent provider: CLI detection, ACP adapter, stream,
  models, text generation, CLI updates, skills discovery (`.cursor/skills`),
  delegation target, capability row, presentation, settings and i18n strings.
- Remove the "Open in Cursor" editor entry, the `~/.cursor/mcp.json` and
  `<project>/.cursor/mcp.json` MCP import, and the unused `OpenInCursor`
  chat link in `ai-elements/open-in-chat.tsx`.
- Saved state: chats, projects and stash items saved with provider `cursor`
  load as `grok`. A moved chat drops its Cursor native session id
  (`remoteConversation*`) so "Continue in terminal" and resume never hand a
  Cursor id to Grok. Model settling then moves them to a Grok model, or to the
  default provider when Grok is not connected. `cursorSelectedModels` and
  `cursor` in `disabledProviders` are dropped on load.
- Grok's own `agent` binary detection stays out of scope: Grok detection uses
  `grok`, not `agent`.

Completion criteria:

- No `cursor` provider id in `PROVIDER_IDS`, schemas, registry, or `AiProvider`.
- Loading state that contains Cursor chats/projects/settings yields Grok
  chats/projects with no remote conversation and no Cursor settings keys.
- typecheck, lint and tests pass.

Validation: `pnpm check:scratch`, `pnpm lint` (one existing warning in an
untouched file), `pnpm typecheck`, and `pnpm test` (244 files) pass. Migration
0011 is covered in `electron/persisted-state.test.js`.

Remaining/deferred: pending `chat_runs` saved for Cursor are not moved (in
backlog.md). Migration 0011 deletes Cursor `provider_sessions` rows and the
`settings.cursorSelectedModels` config row.

Recovery: docs/architecture/tasks/remove-cursor.md, RC-01, done.
