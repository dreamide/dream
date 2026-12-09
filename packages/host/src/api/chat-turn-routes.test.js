// Turns on the host, over the chat routes: they outlive their client, can be
// followed again from the start, run one at a time per chat, stop only when
// told, and are saved to the catalog as they run.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
const { executeChatRequest, registerChatRoutes } = await import(
  "./chat-routes.js"
);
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

const setup = async () => {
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
    projects: [{ id: "p1", path: directory }],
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

test("a Bot's turn is capped at its limit and starts from its instructions and memory", async () => {
  const { app, catalog } = await setup();
  const home = path.join(directory, "bot-home");
  await mkdir(path.join(home, "memory"), { recursive: true });
  await writeFile(path.join(home, "memory", "MEMORY.md"), "- prefers tea\n");
  const now = new Date().toISOString();
  await catalog.bots.writeBot({
    bot: {
      id: "b1",
      model: "m",
      name: "Ann",
      permissionLimit: "ask",
      provider: "openai",
    },
    chat: {
      createdAt: now,
      id: "cb",
      projectId: "pb",
      title: "Ann",
      updatedAt: now,
    },
    project: {
      id: "pb",
      name: "Ann",
      path: home,
      standalone: { botId: "b1", createdAt: now, kind: "bot" },
    },
    type: "create",
  });

  const body = (messages) => ({
    chatId: "cb",
    checkpointsEnabled: false,
    messages,
    model: "m",
    permissionMode: "full-access",
    projectPath: home,
    provider: "openai",
  });
  // A Bot's chat is not sent here: its turns go through the run queue,
  // which gives them the Bot's tools.
  const refused = await app.request("/api/chat", {
    body: JSON.stringify(
      body([{ id: "u0", parts: [{ text: "Hi", type: "text" }], role: "user" }]),
    ),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
  assert.equal(refused.status, 409);
  // However the request names its place: a padded chat id, or the project.
  for (const place of [
    { chatId: " cb " },
    { chatId: undefined, projectId: "pb" },
  ]) {
    const response = await app.request("/api/chat", {
      body: JSON.stringify({
        ...body([
          { id: "u0", parts: [{ text: "Hi", type: "text" }], role: "user" },
        ]),
        ...place,
      }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    assert.equal(response.status, 409);
  }

  // As the run queue runs them.
  const turn = async (messages) => {
    gate.options = null;
    gate.release = null;
    const response = await turns.start({
      chatId: "cb",
      run: (signal) => executeChatRequest(body(messages), { catalog, signal }),
    });
    assert.equal(response.status, 200);
    await waitFor(() => gate.options !== null);
    const options = gate.options;
    await response.body.cancel();
    await waitFor(() => gate.release !== null);
    gate.release();
    await waitFor(() => !turns.isRunning("cb"));
    await waitFor(writesSettled);
    return options;
  };
  const ask = async (id, text) => [
    ...(await transcriptOf(catalog, "cb")),
    { id, parts: [{ text, type: "text" }], role: "user" },
  ];
  const held = async () =>
    (await catalog.providerSession("cb", "openai"))?.botContextFingerprint;

  const first = await turn([
    { id: "u1", parts: [{ text: "Go", type: "text" }], role: "user" },
  ]);
  assert.equal(first.permissionMode, "ask");
  // The Bot's instructions and memory go to the Turn prompt, which gives
  // them to every session that starts fresh.
  assert.equal(first.projectReferencesPrompt, null);
  assert.match(first.sessionContext.text, /^<bot name="Ann">/);
  assert.match(
    first.sessionContext.text,
    /<memory>\n- prefers tea\n<\/memory>/,
  );
  // Its session keeps which context it was given.
  const given = await held();
  assert.equal(given?.length, 64);

  // The same session, with the same memory: not given it again.
  const second = await turn(await ask("u2", "Again"));
  assert.equal(second.resumeSessionId, "session-42");
  assert.equal(second.sessionContext.onResume, false);
  assert.equal(await held(), given);

  // The memory changed: given the new version.
  await writeFile(path.join(home, "memory", "MEMORY.md"), "- prefers coffee\n");
  const third = await turn(await ask("u3", "Once more"));
  assert.equal(third.resumeSessionId, "session-42");
  assert.equal(third.sessionContext.onResume, true);
  assert.match(third.sessionContext.text, /prefers coffee/);

  // A scheduled run (only the Host's bot scheduler marks one) is given it
  // even by a session that holds this version.
  gate.options = null;
  gate.release = null;
  const scheduled = await executeChatRequest(
    {
      botRun: {
        botId: "b1",
        botRunId: "r1",
        scheduleId: "s1",
        scheduledFor: null,
      },
      chatId: "cb",
      checkpointsEnabled: false,
      messages: await ask("u4", "Scheduled"),
      model: "m",
      permissionMode: "full-access",
      projectPath: home,
      provider: "openai",
    },
    { catalog },
  );
  await waitFor(() => gate.options !== null);
  assert.equal(gate.options.resumeSessionId, "session-42");
  assert.equal(gate.options.sessionContext.onResume, true);
  // It is told nobody is watching, and the limit is read as it starts, not
  // when it was queued: the request asked for full access.
  assert.match(
    gate.options.sessionContext.text,
    /This turn is a scheduled run/,
  );
  assert.equal(gate.options.permissionMode, "ask");
  await waitFor(() => gate.release !== null);
  gate.release();
  await scheduled.text();
  await waitFor(writesSettled);

  // A task a run delegated is told so, and a run's message is never an
  // Agent command, whatever it looks like.
  gate.options = null;
  gate.release = null;
  gate.command = { name: "review" };
  const delegated = await executeChatRequest(
    {
      botRun: {
        botId: "b1",
        botRunId: "r1",
        delegated: true,
        scheduleId: "s1",
        scheduledFor: null,
      },
      chatId: "cb",
      checkpointsEnabled: false,
      messages: await ask("u5", "/review the inbox"),
      model: "m",
      permissionMode: "full-access",
      projectPath: home,
      provider: "openai",
    },
    { catalog },
  );
  await waitFor(() => gate.options !== null);
  assert.match(
    gate.options.sessionContext.text,
    /a task delegated by one of your scheduled runs/,
  );
  assert.equal(gate.options.agentCommand, null);
  assert.equal(gate.options.permissionMode, "ask");
  await waitFor(() => gate.release !== null);
  gate.release();
  await delegated.text();
  await waitFor(writesSettled);

  // A run queued for another Bot, whose chat now belongs to this one, is
  // refused rather than run under this Bot's limit.
  gate.options = null;
  const moved = await executeChatRequest(
    {
      botRun: {
        botId: "b2",
        botRunId: "r2",
        scheduleId: "s2",
        scheduledFor: null,
      },
      chatId: "cb",
      checkpointsEnabled: false,
      messages: await ask("u6", "Elsewhere"),
      model: "m",
      permissionMode: "full-access",
      projectPath: home,
      provider: "openai",
    },
    { catalog },
  );
  assert.equal(moved.status, 409);
  assert.equal(gate.options, null);
});

test("a Bot run whose chat no longer belongs to a Bot is refused, not run uncapped", async () => {
  const { catalog } = await setup();
  const response = await executeChatRequest(
    {
      botRun: {
        botId: "b1",
        botRunId: "r1",
        scheduleId: "s1",
        scheduledFor: null,
      },
      chatId: "c1",
      checkpointsEnabled: false,
      messages: [
        { id: "u1", parts: [{ text: "Go", type: "text" }], role: "user" },
      ],
      model: "m",
      permissionMode: "full-access",
      projectPath: directory,
      provider: "openai",
    },
    { catalog },
  );
  assert.equal(response.status, 409);
  assert.equal(gate.options, null);
});
