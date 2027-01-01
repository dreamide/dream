// Turns on the host, over the chat routes: they outlive their client, can be
// followed again from the start, run one at a time per chat, stop only when
// told, and are saved to the catalog as they run.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, test, vi } from "vitest";

const gate = vi.hoisted(() => ({
  browserTools: "none",
  command: null,
  options: null,
  release: null,
  signal: null,
}));

vi.mock("./providers/registry.js", async () => {
  const { streamAgentTurn } = await import("./chat/agent-turn.js");
  return {
    getProvider: () => ({
      id: "openai",
      browserTools: gate.browserTools,
      checkReady: async () => null,
      stream: (options) => {
        const { abortSignal, messages, responseMessageMetadata } = options;
        gate.options = options;
        return streamAgentTurn({
          abortSignal,
          execute: async (turn) => {
            gate.signal = abortSignal;
            turn.text("Working", "t1");
            turn.endText("t1");
            await new Promise((resolve) => {
              gate.release = resolve;
              abortSignal?.addEventListener("abort", resolve, { once: true });
            });
            turn.session("session-42");
            turn.text(" done.", "t2");
          },
          label: "Test",
          messages,
          model: "m",
          projectPath: options.projectPath,
          provider: "openai",
          responseMessageMetadata,
        });
      },
    }),
  };
});

// Every message reads as an Agent command while `gate.command` is set.
vi.mock("./chat/command-dispatch.js", async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    resolveCommandDispatch: vi.fn((options) =>
      gate.command ? gate.command : original.resolveCommandDispatch(options),
    ),
  };
});

const { createTurnRegistry } = await import("./chat/turn-registry.js");
const { setBrowserBridge, setBrowserMcpEndpoint } = await import(
  "./browser-bridge.js"
);
const {
  attachBrowser,
  resetSharedBrowserTurnsForTests,
  resolveSharedBrowserProject,
} = await import("./chat/browser-attach.js");
const { registerChatRoutes } = await import("./chat-routes.js");
const { createHostCatalog } = await import("../host/catalog.js");
const { configureHostDataDirectory } = await import("../host/host-paths.js");
const persisted = await import("../persisted-state.js");
const { createInThreadStateWriter } = await import("../host/state-writes.js");

let directory = null;
let turns = null;
// Writes the host started; a turn's last ones land after it stops running.
const pendingWrites = new Set();
const trackWrite = (write) => {
  const promise = Promise.resolve().then(write);
  pendingWrites.add(promise);
  promise.then(
    () => pendingWrites.delete(promise),
    () => pendingWrites.delete(promise),
  );
  return promise;
};

// Settled: no write pending across a whole turn of the event loop. The host
// observer's last steps (the final save, then the chat read and the session
// change) each start when the one before settles, a few microtasks later,
// so a check made between two of them would see none pending.
const writesSettled = async () => {
  if (pendingWrites.size > 0) return false;
  await new Promise((resolve) => setImmediate(resolve));
  return pendingWrites.size === 0;
};

afterEach(async () => {
  gate.release?.();
  gate.release = null;
  gate.signal = null;
  gate.browserTools = "none";
  gate.command = null;
  gate.options = null;
  // A write after the database closes would reopen it and keep it locked.
  if (turns) await waitFor(() => !turns.isRunning("c1"));
  await waitFor(writesSettled);
  turns = null;
  persisted.closePersistedStateDatabase();
  // Windows can hold the database file for a moment after it is closed.
  if (directory) {
    await rm(directory, { force: true, maxRetries: 5, recursive: true });
  }
  directory = null;
  setBrowserBridge(null);
  setBrowserMcpEndpoint(null);
  resetSharedBrowserTurnsForTests();
});

const setup = async (project = {}) => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-turns-"));
  configureHostDataDirectory(directory);
  const events = [];
  const saves = [];
  const writer = createInThreadStateWriter();
  const catalog = createHostCatalog({
    events: { publish: (event) => events.push(event) },
    // The same writes as the save queue, in this thread, each one tracked.
    getWriter: () => ({
      ...writer,
      write: (name, payload) => {
        if (name === "transcript") saves.push(payload);
        return trackWrite(() => writer.write(name, payload));
      },
    }),
  });
  await catalog.applyChanges({
    chats: [{ id: "c1", projectId: "p1", title: "Chat" }],
    projects: [{ ...project, id: "p1", path: directory }],
  });
  turns = createTurnRegistry();
  const app = new Hono();
  registerChatRoutes(app, { catalog, turns });

  const startTurn = (
    messages = [
      { id: "u1", parts: [{ text: "Go", type: "text" }], role: "user" },
    ],
    extra = {},
  ) =>
    app.request("/api/chat", {
      body: JSON.stringify({
        ...extra,
        chatId: "c1",
        checkpointsEnabled: false,
        messages,
        model: "m",
        projectPath: directory,
        provider: "openai",
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
  return { app, catalog, events, saves, startTurn, turns };
};

const transcriptOf = async (catalog, chatId) =>
  JSON.parse(await catalog.getTranscriptJson(chatId));

const waitFor = async (check) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting.");
};

test("a turn outlives its client and is saved, provider session included", async () => {
  const { catalog, startTurn, turns } = await setup();

  const response = await startTurn();
  assert.equal(response.status, 200);
  // The client goes away mid-turn.
  await response.body.cancel();
  await waitFor(() => gate.release !== null);
  gate.release();
  await waitFor(() => !turns.isRunning("c1"));

  // Saved by the host, the client's own request first.
  await waitFor(async () => {
    const transcript = await transcriptOf(catalog, "c1");
    return transcript.length === 2 && transcript[1].role === "assistant";
  });
  const [user, assistant] = await transcriptOf(catalog, "c1");
  assert.equal(user.id, "u1");
  assert.match(
    assistant.parts
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join(""),
    /Working done\./,
  );
  await waitFor(
    async () =>
      (await catalog.getChat("c1"))?.remoteConversationId === "session-42",
  );
});

test("a reconnecting client follows the running turn from its start", async () => {
  const { app, startTurn } = await setup();
  const response = await startTurn();
  await response.body.cancel();
  await waitFor(() => gate.release !== null);

  const resumed = await app.request("/api/chat/c1/stream");
  gate.release();
  const text = await resumed.text();

  assert.equal(resumed.status, 200);
  assert.match(text, /Working/);
  assert.match(text, /done\./);
  assert.equal((await app.request("/api/chat/c1/stream")).status, 204);
});

test("a second turn in the same chat is refused while one runs", async () => {
  const { startTurn } = await setup();
  const first = await startTurn();
  await waitFor(() => gate.release !== null);

  const second = await startTurn();

  assert.equal(second.status, 409);
  gate.release();
  await first.text();
});

test("only the stop route ends a turn early", async () => {
  const { app, startTurn, turns } = await setup();
  const response = await startTurn();
  await response.body.cancel();
  await waitFor(() => gate.signal !== null);
  assert.equal(gate.signal.aborted, false);

  const stopped = await app.request("/api/chat/stop", {
    body: JSON.stringify({ chatId: "c1" }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });

  assert.deepEqual(await stopped.json(), { stopped: true });
  assert.equal(gate.signal.aborted, true);
  await waitFor(() => !turns.isRunning("c1"));
});

test("a turn gets its browser by the Provider's mechanism, names it by the session it reports, and releases it when it settles", async () => {
  gate.browserTools = "shared-url";
  setBrowserBridge({ sendCommand: async () => ({ tabs: [] }) });
  setBrowserMcpEndpoint({
    headers: {},
    url: "http://127.0.0.1:4000/api/mcp/browser",
  });
  // Another shared-url turn, already running in another project.
  const other = attachBrowser({ mechanism: "shared-url", projectId: "p2" });
  const { startTurn, turns } = await setup();

  const response = await startTurn(undefined, { projectId: "p1" });
  await response.body.cancel();
  await waitFor(() => gate.release !== null);
  assert.equal(gate.options.browserMcpServer, null);
  assert.equal(
    gate.options.mcpServers.at(-1).url,
    "http://127.0.0.1:4000/api/mcp/browser",
  );
  assert.equal(resolveSharedBrowserProject(), "p1");

  gate.release();
  await waitFor(() => !turns.isRunning("c1"));
  // Released: the guess is the turn still running; the session it reported
  // (`turn.session("session-42")`) still names its project.
  assert.equal(resolveSharedBrowserProject(), "p2");
  assert.equal(resolveSharedBrowserProject({ sessionId: "session-42" }), "p1");
  other.end();
});

test("a stopped turn releases its browser too", async () => {
  gate.browserTools = "shared-url";
  const other = attachBrowser({ mechanism: "shared-url", projectId: "p2" });
  const { app, startTurn, turns } = await setup();
  const response = await startTurn(undefined, { projectId: "p1" });
  await response.body.cancel();
  await waitFor(() => gate.signal !== null);
  assert.equal(resolveSharedBrowserProject(), "p1");

  await app.request("/api/chat/stop", {
    body: JSON.stringify({ chatId: "c1" }),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  await waitFor(() => !turns.isRunning("c1"));
  assert.equal(resolveSharedBrowserProject(), "p2");
  other.end();
});

test("an in-process turn gets the server object and no endpoint", async () => {
  gate.browserTools = "in-process";
  setBrowserBridge({ sendCommand: async () => ({ tabs: [] }) });
  const { startTurn } = await setup();
  const response = await startTurn(undefined, { projectId: "p1" });
  await waitFor(() => gate.release !== null);
  assert.ok(gate.options.browserMcpServer);
  assert.deepEqual(gate.options.mcpServers, []);
  assert.equal(resolveSharedBrowserProject(), null);
  gate.release();
  await response.text();
});

test("a bot's turn gets no browser, since its view shows none", async () => {
  gate.browserTools = "in-process";
  setBrowserBridge({ sendCommand: async () => ({ tabs: [] }) });
  const { startTurn } = await setup({
    standalone: { createdAt: "2026-01-01T00:00:00Z", kind: "dream.bot" },
  });
  const response = await startTurn(undefined, { projectId: "p1" });
  await waitFor(() => gate.release !== null);
  assert.equal(gate.options.browserMcpServer, null);
  gate.release();
  await response.text();
});

test("a running turn is saved as it goes, the request once, then only the message it is writing", async () => {
  const { catalog, events, saves, startTurn, turns } = await setup();
  const request = [
    { id: "u1", parts: [{ text: "Hi", type: "text" }], role: "user" },
    { id: "a1", parts: [{ text: "Hello", type: "text" }], role: "assistant" },
    { id: "u2", parts: [{ text: "Go", type: "text" }], role: "user" },
  ];
  const assistantText = async () =>
    (await transcriptOf(catalog, "c1"))
      .at(-1)
      ?.parts.filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("");

  const response = await startTurn(request);
  await response.body.cancel();
  // The test provider marks no steps; what it wrote is saved while it waits.
  await waitFor(async () => (await assistantText()) === "Working");
  assert.equal(turns.isRunning("c1"), true);

  gate.release();
  await waitFor(() => !turns.isRunning("c1"));
  await waitFor(async () => (await assistantText()) === "Working done.");

  assert.ok(saves.length > 1);
  const [first, ...rest] = saves;
  assert.equal(first.fromIndex ?? 0, 0);
  assert.deepEqual(
    first.messages.map((message) => message.role),
    ["user", "assistant", "user", "assistant"],
  );
  for (const save of rest) {
    assert.equal(save.fromIndex, 3);
    assert.equal(save.messages.length, 1);
    assert.equal(save.messages[0].role, "assistant");
  }
  assert.ok(rest.at(-1).messages[0].metadata.completedAt);

  assert.deepEqual(
    (await transcriptOf(catalog, "c1"))
      .map((message) => message.id)
      .slice(0, 3),
    ["u1", "a1", "u2"],
  );
  // Clients are told the whole transcript's length either way.
  assert.ok(
    events
      .filter((event) => event.kind === "transcript")
      .every((event) => event.messageCount === 4),
  );
});

test("malformed or incomplete chat input never starts a turn", async () => {
  const { app, saves, turns } = await setup();
  for (const body of ["", "{", "null", '{"chatId":"c1"}']) {
    const response = await app.request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    });
    assert.equal(response.status, 400);
    assert.equal(turns.isRunning("c1"), false);
    assert.equal(gate.options, null);
    assert.deepEqual(saves, []);
  }
});
