# Inline HTML replies

## HTML-01: Codex interactive replies

Status: implemented against 2b976cbe, desktop acceptance pending.

Show a working interactive visual at the point Codex publishes it, including
while more text streams, with tool activity collapsed and after reopening.
Preserve ordinary Markdown, code samples, other tools and other Providers.

Scope and completion criteria

- Define `html_render` with Dream's dynamic tool helpers. Accept a nonempty
  title up to 120 characters, self-contained inline HTML up to 1 MiB UTF-8
  and optional initial CSS height (320 by default, 100–900). Exclude paths
  and URLs. Return only JSON text containing `htmlRender` with version 1,
  Host-generated attachmentId, title and height. Share the decoder in Protocol.
- Publish atomically for the live turn's Chat, independently of Codex.
  Authenticate reads, enforce ownership, survive restart, preserve branched
  messages across deletion and reclaim failed or removed documents.
- Offer it on every Codex turn without widening delegation. Use the same tool
  names to refresh stale Provider sessions once and resume compatible ones.
  Check thread, turn and cancellation. Keep markup out of Dream's transcript,
  logs and replay. Record one tool part with only title and height as input.
- Flush chip groups around each built-in call. Show pending, failure, missing
  and retry states. Keep two frames separated by prose in order with grouping
  on or off. Preserve toggled controls during later stream updates.
- Fetch JSON in the parent. Isolate untrusted srcDoc with allow-scripts only,
  no referrer, restrictive CSP before markup and Electron navigation guards.
  Allow inline scripts/styles and data images/fonts only. No privileged
  access or external destinations. Fail closed without isolation. Exchange
  only theme and validated, source-checked, bounded ResizeObserver heights.
  Scroll overflow and tear down listeners.

### Acceptance

- Run pnpm typecheck and pnpm lint. Use only an existing development app.
  No new tests, server launch, commits or pushes.
- In real Codex ask “Show monthly sales of 12, 27 and 18 as an interactive
  bar chart with a toggle for percentages.” Toggle, resize, switch themes,
  reopen, capture a screenshot, check new and existing sessions.
- Check simultaneous chats, branch and delete original, cross-chat denial,
  HTML source, malformed/missing/oversized/cancelled calls, unrelated frame
  messages, navigation, network, parent isolation and non-Codex rendering.

Deferred: other providers, headless html_preview, external assets, local
files, full-screen mode and general-purpose MCP Apps.

### Validation on 2026-12-28

- `pnpm typecheck`, `pnpm lint`, `git diff --check` and `pnpm check:renderer`
  passed. All 146 targeted existing tests passed across eight files, covering
  Codex replay, session compatibility, catalog writes and upgrades, host routes,
  tool calls, package boundaries and the protocol lock. The first upgrade
  check replayed the migration over an existing table. Making table and index
  creation idempotent fixed it. No pre-existing check failures observed.
- Used a disposable SQLite catalog and Dream's real turn path with Codex CLI
  0.180.0 and gpt-6.3-astra. The account did not support the initial gpt-5.4
  selection. An early sales turn requested directory access and was stopped.
  With direct visual guidance, the exact prompt produced one completed tool
  part and a functional chart. Dream recorded only title, height and a compact
  reference. A source request returned a fenced HTML sample. Two simultaneous
  chats published separate visuals. A session with its tool stamp removed
  reconstructed once and the next turn resumed. A compatible saved session
  also resumed after restarting the provider process.
- Reopened the database in a new process, copied a branch at its saved message,
  purged the source and read the branch. In-process requests through the
  remote API with a disposable view grant returned 401 without credentials,
  200 as JSON for the branch and 404 for the purged or unrelated chat.
  Removing a message reclaimed its document. A 1,050,007-byte UTF-8 input,
  path, URL and aborted calls failed. Cancelling during publication and
  settling left zero unbound rows. SQLite foreign key checks were clean.
- In an isolated offline Electron window, rendered the saved real messages
  with ChatMessage, the native frame guard, a stand-in desktop capability
  and in-memory reads of the saved documents. Switched from sales to shares
  (21.1%, 47.4%, 31.6%), added text, resized 760 to 530 px and changed
  theme without resetting the toggle. Reopening showed one working chart.
  Two frames kept order and state around chips and prose with grouping
  enabled and disabled. Checked fenced code, an unrelated MCP tool with
  non-Codex metadata, malformed and missing results, and retry after a
  simulated transient read failure.
- The offline frame reported an opaque origin and empty referrer. Parent DOM
  and storage reads failed. Dream, Node and peer connection globals were
  unavailable. CSP blocked remote image and fetch requests, native navigation
  was prevented, unrelated messages and nonfinite heights were ignored, and
  an oversized body stopped at 900 px. The offline page has no parent CSP.
  The application renderer has no inline-script prohibition in this checkout.
  A missing isolation flag or a blocked bootstrap shows an inline error.

### Remaining work

`pnpm inspect:dev` repeatedly found no running renderer for this checkout.
No development server was started. In the next running development desktop,
confirm the real preload flag, host restart and authenticated transport end
to end. Repeat live streaming, Stop during a call, reopening, simultaneous
chats and branch deletion through the UI. Check an actual non-Codex turn.
Offline inspection and direct Host operations covered the components separately.

Recovery: docs/architecture/tasks/inline-html-replies.md, HTML-01. Keep this
task open until the desktop checks above are complete.

### Changed files

- GLOSSARY.m — [GLOSSARY.md](../../../GLOSSARY.md)
- docs/architecture/tasks — [inline-html-replies.md](../../../docs/architecture/tasks/inline-html-replies.md)
- electron — [inline-frames.js](../../../electron/inline-frames.js), [main.js](../../../electron/main.js), [preload.js](../../../electron/preload.js)
- packages/host/src/api — [catalog-routes.js](../../../packages/host/src/api/catalog-routes.js), [chat-routes.js](../../../packages/host/src/api/chat-routes.js)
- packages/host/src/api/chat — [codex-app-server-client.js](../../../packages/host/src/api/chat/codex-app-server-client.js), [codex-app-server.js](../../../packages/host/src/api/chat/codex-app-server.js), [html-render.js](../../../packages/host/src/api/chat/html-render.js)
- packages/host/src/api/shared — [mcp-handler.js](../../../packages/host/src/api/shared/mcp-handler.js)
- packages/host/src/db — [schema.ts](../../../packages/host/src/db/schema.ts)
- packages/host/src/drizzle — [0023_html_documents.sql](../../../packages/host/src/drizzle/0023_html_documents.sql)
- packages/host/src/drizzle/meta — [0023_snapshot.json](../../../packages/host/src/drizzle/meta/0023_snapshot.json), [_journal.json](../../../packages/host/src/drizzle/meta/_journal.json)
- packages/host/src/host — [catalog-store.js](../../../packages/host/src/host/catalog-store.js), [catalog.js](../../../packages/host/src/host/catalog.js), [html-documents.js](../../../packages/host/src/host/html-documents.js), [index.js](../../../packages/host/src/host/index.js), [state-writes.js](../../../packages/host/src/host/state-writes.js)
- packages/protocol — [protocol-lock.json](../../../packages/protocol/protocol-lock.json)
- packages/protocol/src — [host-protocol.js](../../../packages/protocol/src/host-protocol.js), [host-routes.js](../../../packages/protocol/src/host-routes.js), [html-render.js](../../../packages/protocol/src/html-render.js), [tool-call.js](../../../packages/protocol/src/tool-call.js)
- packages/protocol/src/schemas — [catalog.js](../../../packages/protocol/src/schemas/catalog.js)
- packages/protocol/src/types — [routes.ts](../../../packages/protocol/src/types/routes.ts)
- src/components/ide/chat — [chat-message.tsx](../../../src/components/ide/chat/chat-message.tsx), [html-render-document.ts](../../../src/components/ide/chat/html-render-document.ts), [html-render-frame.tsx](../../../src/components/ide/chat/html-render-frame.tsx)
- src/i18n/messages — [de.json](../../../src/i18n/messages/de.json), [en.json](../../../src/i18n/messages/en.json), [es.json](../../../src/i18n/messages/es.json), [fr.json](../../../src/i18n/messages/fr.json), [it.json](../../../src/i18n/messages/it.json), [ja.json](../../../src/i18n/messages/ja.json), [ko.json](../../../src/i18n/messages/ko.json), [pt.json](../../../src/i18n/messages/pt.json), [vi.json](../../../src/i18n/messages/vi.json), [zh-Hans.json](../../../src/i18n/messages/zh-Hans.json), [zh-Hant.json](../../../src/i18n/messages/zh-Hant.json)
- src/lib — [api-client.ts](../../../src/lib/api-client.ts), [electron.ts](../../../src/lib/electron.ts)
- src/types — [ide.ts](../../../src/types/ide.ts)

The locale files already had unrelated edits. Only the two visual error
messages were added to each. Existing app menu and host setup edits were
left alone.

### References

[T3 visual replies](https://github.com/pingdotgg/t3code/blob/main/docs/user/html-renders.md),
[tool definitions](https://github.com/pingdotgg/t3code/blob/main/apps/server/src/mcp/toolkits/html/tools.ts),
[frame](https://github.com/pingdotgg/t3code/blob/main/apps/web/src/components/files/BrowserDocumentFrame.tsx),
[iframe sandbox](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox),
[Electron security](https://www.electronjs.org/docs/latest/tutorial/security)
and [frame navigation](https://www.electronjs.org/docs/latest/api/web-contents#event-will-frame-navigate).
