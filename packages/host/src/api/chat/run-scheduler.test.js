import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_HOST_SETTINGS } from "@dream/protocol/host-settings.js";
import { afterEach, test } from "vitest";
import { createHostCatalog } from "../../host/catalog.js";
import {
  createCatalogReadPool as createStateReadPool,
  createCatalogSaveQueue as createStateSaveQueue,
} from "../../host/catalog-storage.js";
import { getProvider } from "../providers/registry.js";
import { streamAgentTurn } from "./agent-turn.js";
import { createDelegationService } from "./delegation.js";
import { resolveRunRequest } from "./run-config.js";
import { createRunScheduler } from "./run-scheduler.js";
import { executeAgentTurn } from "./turn-execution.js";
import { createTurnRegistry } from "./turn-registry.js";
import { prepareTurnTranscript } from "./turn-transcript.js";

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const until = async (read, predicate) => {
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("Queue did not settle.");
};

const request = (id, text = id) => ({
  requestId: id,
  chatId: "c",
  provider: "openai",
  model: "test",
  projectPath: "/workspace",
  message: { id, role: "user", parts: [{ type: "text", text }] },
});

async function setup(publish = () => {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "dream-run-queue-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const databasePath = path.join(directory, "state.db");
  const writer = createStateSaveQueue({ databasePath });
  cleanups.push(() => writer.flushAndClose());
  const reader = createStateReadPool({ databasePath, whenReady: writer.ready });
  cleanups.push(() => reader.close());
  const catalog = createHostCatalog({
    events: { publish },
    getWriter: () => writer,
    getReader: () => reader,
  });
  await catalog.applyChanges({
    projects: [{ id: "p", path: "/workspace", name: "p" }],
    chats: [{ id: "c", projectId: "p", title: "c" }],
  });
  return { writer, catalog };
}

function schedulerFor(catalog, execute, options = {}) {
  const turns = createTurnRegistry();
  const scheduler = createRunScheduler({ catalog, turns, execute, ...options });
  cleanups.push(() => scheduler.close());
  return { scheduler, turns };
}

// Hold the first receipt of this kind after its SQLite write has committed.
function delayReceipt(catalog, type) {
  const committed = Promise.withResolvers();
  const release = Promise.withResolvers();
  let delayed = false;
  return {
    committed: committed.promise,
    release: release.resolve,
    catalog: {
      ...catalog,
      runs: {
        ...catalog.runs,
        async mutateRunQueue(operation) {
          const result = await catalog.runs.mutateRunQueue(operation);
          if (operation.type === type && !delayed) {
            delayed = true;
            committed.resolve();
            await release.promise;
          }
          return result;
        },
      },
    },
  };
}

test("Pause after enqueue survives a delayed receipt and a duplicate submission", async () => {
  const { catalog } = await setup();
  const gate = delayReceipt(catalog, "enqueue");
  const started = [];
  const { scheduler } = schedulerFor(gate.catalog, (data) => {
    started.push(data.message.id);
    return new Response("data: [DONE]\n\n");
  });
  const first = scheduler.submit(request("one"));
  try {
    await gate.committed;
    assert.equal((await scheduler.list("c")).runs[0].status, "queued");
    await scheduler.control({ chatId: "c", action: "pause" });
  } finally {
    gate.release();
  }
  await first;
  assert.equal((await scheduler.submit(request("one"))).duplicate, true);
  const held = await scheduler.list("c");
  assert.equal(held.paused, true);
  assert.equal(held.runs[0].status, "queued");
  assert.deepEqual(started, []);

  await scheduler.submit(request("two"));
  await until(
    () => scheduler.list("c"),
    (queue) => queue.runs.every((run) => run.status === "completed"),
  );
  assert.deepEqual(started, ["one", "two"]);
});

test("Stop during a claim returns the run to the paused queue before dispatch", async () => {
  const { catalog } = await setup();
  const gate = delayReceipt(catalog, "claim");
  let started = 0;
  const { scheduler } = schedulerFor(gate.catalog, () => {
    started++;
    return new Response("data: [DONE]\n\n");
  });
  await scheduler.submit(request("one"));
  try {
    await gate.committed;
    await scheduler.control({ chatId: "c", action: "stop" });
  } finally {
    gate.release();
  }
  await until(
    () => scheduler.list("c"),
    (queue) => queue.paused && queue.runs[0].status === "queued",
  );
  assert.equal(started, 0);
  await scheduler.control({ chatId: "c", action: "resume" });
  await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[0].status === "completed",
  );
  assert.equal(started, 1);
});

test("a run stopped during claim stays stopped when new work resumes dispatch", async () => {
  const { catalog } = await setup();
  const gate = delayReceipt(catalog, "claim");
  const started = [];
  const { scheduler } = schedulerFor(gate.catalog, ({ message }) => {
    started.push(message.id);
    return new Response("data: [DONE]\n\n");
  });
  await scheduler.submit(request("one"));
  try {
    await gate.committed;
    await scheduler.stopRun("c", "one");
    assert.equal((await catalog.getRun("one")).status, "cancelled");
  } finally {
    gate.release();
  }
  await scheduler.submit(request("two"));
  await until(
    () => catalog.getRun("two"),
    (run) => run.status === "completed",
  );
  assert.deepEqual(started, ["two"]);
});

test("a retry owns its answer beyond the most recent transcript page", async () => {
  const { catalog } = await setup();
  let attempt = 0;
  const { scheduler } = schedulerFor(
    catalog,
    async ({ messages }, { runId, signal, requestSaved, onChunk }) =>
      executeAgentTurn(
        {
          catalog,
          chatId: "c",
          runId,
          requestMessages: messages,
          transcript: prepareTurnTranscript(messages, { saved: requestSaved }),
          onChunk,
        },
        () =>
          streamAgentTurn({
            provider: "openai",
            messages,
            abortSignal: signal,
            execute: async (turn) => {
              turn.text(++attempt === 1 ? "partial" : "successful retry");
              if (attempt === 1) throw new Error("provider failed");
            },
          }),
      ),
  );
  await scheduler.submit(request("one"));
  await until(
    () => catalog.getRun("one"),
    (run) => run.status === "failed",
  );
  assert.equal(await catalog.runReply("one"), "partial");
  await scheduler.control({ chatId: "c", id: "one", action: "retry" });
  assert.equal(await catalog.runReply("one"), null);
  await scheduler.control({ chatId: "c", action: "resume" });
  await until(
    () => catalog.getRun("one"),
    (run) => run.status === "completed",
  );
  assert.equal(await catalog.runReply("one"), "successful retry");
  const messages = await catalog.getTranscript("c");
  await catalog.saveTranscript(
    "c",
    Array.from({ length: 42 }, (_, i) => ({
      id: `later-${i}`,
      role: i % 2 ? "assistant" : "user",
      parts: [],
    })),
    { fromIndex: messages.length },
  );
  assert.equal(await catalog.runReply("one"), "successful retry");
  assert.equal((await scheduler.submit(request("one"))).duplicate, true);
});

test("ordered durable submissions deduplicate and each sees the previous saved answer", async () => {
  const { catalog } = await setup();
  const inputs = [];
  const { scheduler } = schedulerFor(
    catalog,
    async (data, { signal, onChunk }) => {
      inputs.push(data.messages);
      return executeAgentTurn(
        {
          catalog,
          chatId: "c",
          requestMessages: data.messages,
          projectPath: "/workspace",
          onChunk,
        },
        () =>
          streamAgentTurn({
            provider: "openai",
            messages: data.messages,
            abortSignal: signal,
            execute: async (turn) => {
              turn.text(`answer ${inputs.length}`);
            },
          }),
      );
    },
  );
  const first = await scheduler.submit(request("one"));
  const duplicate = await scheduler.submit(request("one"));
  await scheduler.submit(request("two"));
  assert.equal(first.duplicate, false);
  assert.equal(duplicate.duplicate, true);
  await until(
    () => scheduler.list("c"),
    (queue) =>
      queue.runs.length === 2 &&
      queue.runs.every((run) => run.status === "completed"),
  );
  assert.equal(inputs.length, 2);
  assert.deepEqual(
    inputs[1].map((message) => message.role),
    ["user", "assistant", "user"],
  );
  assert.equal(inputs[1][1].parts[0].text, "answer 1");
  await assert.rejects(
    scheduler.submit(request("one", "changed")),
    /different submission/,
  );
  await scheduler.submit(request("one"));
  assert.equal(inputs.length, 2);
});

test("process loss interrupts claimed work and holds remaining work until explicit resume", async () => {
  const { catalog, writer } = await setup();
  const { requestId, chatId, ...payload } = request("uncertain");
  await writer.write("run-queue", {
    type: "enqueue",
    chatId,
    id: requestId,
    request: payload,
  });
  await writer.write("run-queue", { type: "claim", chatId });
  const second = request("next");
  const { requestId: nextId, chatId: nextChat, ...nextPayload } = second;
  await writer.write("run-queue", {
    type: "enqueue",
    chatId: nextChat,
    id: nextId,
    request: nextPayload,
  });
  let calls = 0;
  const { scheduler } = schedulerFor(catalog, () => {
    calls++;
    return new Response("data: [DONE]\n\n");
  });
  const recovered = await scheduler.list("c");
  assert.equal(recovered.paused, true);
  assert.deepEqual(
    recovered.runs.map((run) => run.status),
    ["interrupted", "queued"],
  );
  await scheduler.submit(request("uncertain"));
  assert.equal(calls, 0);
  await scheduler.control({ chatId: "c", action: "resume" });
  await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[1].status === "completed",
  );
  assert.equal(calls, 1);
  assert.equal((await scheduler.list("c")).runs[0].status, "interrupted");
});

test("Stop holds the queue while the stopped turn settles; cancelled work never starts", async () => {
  const { catalog } = await setup();
  let calls = 0;
  let release;
  const { scheduler, turns } = schedulerFor(
    catalog,
    async (_data, { signal }) => {
      calls++;
      return new Response(
        new ReadableStream({
          start(controller) {
            signal.addEventListener(
              "abort",
              () => {
                release = () => controller.close();
              },
              { once: true },
            );
          },
        }),
      );
    },
  );
  await scheduler.submit(request("one"));
  await scheduler.submit(request("two"));
  await until(() => Promise.resolve(turns.isRunning("c")), Boolean);
  // Wait until the provider has installed its abort listener.
  await until(
    () => Promise.resolve(calls),
    (value) => value === 1,
  );
  await scheduler.control({ chatId: "c", action: "stop" });
  assert.equal((await scheduler.list("c")).runs[0].status, "running");
  await scheduler.control({ chatId: "c", action: "cancel", id: "two" });
  release();
  // Stopped on purpose: finished business, not an interruption to review.
  await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[0].status === "cancelled",
  );
  await scheduler.control({ chatId: "c", action: "resume" });
  assert.equal(calls, 1);
  assert.equal((await scheduler.list("c")).runs[1].status, "cancelled");
});

test("after Stop, the next message runs without an explicit resume", async () => {
  const { catalog } = await setup();
  let calls = 0;
  const { scheduler, turns } = schedulerFor(
    catalog,
    async (_data, { signal }) => {
      calls++;
      if (calls > 1) return new Response("data: [DONE]\n\n");
      return new Response(
        new ReadableStream({
          start(controller) {
            signal.addEventListener("abort", () => controller.close(), {
              once: true,
            });
          },
        }),
      );
    },
  );
  await scheduler.submit(request("one"));
  await until(
    () => Promise.resolve(calls),
    (value) => value === 1,
  );
  await scheduler.control({ chatId: "c", action: "stop" });
  await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[0].status === "cancelled",
  );
  assert.equal(turns.isRunning("c"), false);
  await scheduler.submit(request("two"));
  const queue = await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[1]?.status === "completed",
  );
  assert.equal(queue.paused, false);
  assert.equal(calls, 2);
});

test("after a failure, a new message resumes the queue and dismisses the failed run", async () => {
  const { catalog } = await setup();
  let calls = 0;
  const { scheduler } = schedulerFor(catalog, async () => {
    calls++;
    if (calls === 1) throw new Error("Provider failed.");
    return new Response("data: [DONE]\n\n");
  });
  await scheduler.submit(request("one"));
  const failed = await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[0].status === "failed",
  );
  assert.equal(failed.paused, true);
  await scheduler.submit(request("two"));
  const queue = await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[1]?.status === "completed",
  );
  assert.equal(queue.paused, false);
  assert.equal(queue.runs[0].status, "cancelled");
});

test("pause holds queued work but lets the live turn finish; resume does not wait for it", async () => {
  const { catalog } = await setup();
  let calls = 0;
  let finish;
  const { scheduler, turns } = schedulerFor(catalog, async () => {
    calls++;
    if (calls > 1) return new Response("data: [DONE]\n\n");
    return new Response(
      new ReadableStream({
        start(controller) {
          finish = () => controller.close();
        },
      }),
    );
  });
  await scheduler.submit(request("one"));
  await scheduler.submit(request("two"));
  await until(
    () => Promise.resolve(calls),
    (value) => value === 1,
  );
  await scheduler.control({ chatId: "c", action: "pause" });
  finish();
  let queue = await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[0].status === "completed",
  );
  assert.equal(queue.paused, true);
  assert.equal(queue.runs[1].status, "queued");
  assert.equal(calls, 1);
  await scheduler.control({ chatId: "c", action: "resume" });
  queue = await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[1].status === "completed",
  );
  assert.equal(calls, 2);

  // Pausing and resuming during a live turn returns at once and the queue
  // continues after it.
  calls = 0;
  await scheduler.submit(request("three"));
  await scheduler.submit(request("four"));
  await until(
    () => Promise.resolve(calls),
    (value) => value === 1,
  );
  await scheduler.control({ chatId: "c", action: "pause" });
  await scheduler.control({ chatId: "c", action: "resume" });
  assert.equal(turns.isRunning("c"), true);
  finish();
  await until(
    () => scheduler.list("c"),
    (queue) => queue.runs.every((run) => run.status === "completed"),
  );
  assert.equal(calls, 2);
});

test("a failed or interrupted run can be removed instead of retried; a running one cannot", async () => {
  const { catalog } = await setup();
  let calls = 0;
  let finish;
  const { scheduler, turns } = schedulerFor(catalog, async () => {
    calls++;
    if (calls === 1) throw new Error("Provider failed.");
    return new Response(
      new ReadableStream({
        start(controller) {
          finish = () => controller.close();
        },
      }),
    );
  });
  await scheduler.submit(request("one"));
  await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[0].status === "failed",
  );
  await scheduler.control({ chatId: "c", action: "cancel", id: "one" });
  await scheduler.control({ chatId: "c", action: "retry", id: "one" });
  assert.equal((await scheduler.list("c")).runs[0].status, "cancelled");

  await scheduler.control({ chatId: "c", action: "resume" });
  await scheduler.submit(request("two"));
  // The chat is claimed before the provider answers: wait for its stream.
  await until(() => Promise.resolve(turns.isRunning("c") && finish), Boolean);
  await scheduler.control({ chatId: "c", action: "cancel", id: "two" });
  assert.equal((await scheduler.list("c")).runs[1].status, "running");
  finish();
  await until(
    () => scheduler.list("c"),
    (queue) => queue.runs[1].status === "completed",
  );
  assert.equal(calls, 2);
});

test("delegated tasks deduplicate, retain results across service restart, and enforce scope and permissions", async () => {
  const events = [];
  const { catalog } = await setup((event) => events.push(event));
  let parentScope;
  const { scheduler } = schedulerFor(
    catalog,
    async (data, { signal, orchestration }) => {
      if (data.chatId === "c") {
        parentScope = orchestration;
        return new Response(
          new ReadableStream({
            start(controller) {
              signal.addEventListener("abort", () => controller.close(), {
                once: true,
              });
            },
          }),
        );
      }
      assert.equal(data.provider, "openai");
      assert.equal(data.permissionMode, "ask");
      await catalog.saveTranscript(data.chatId, [
        ...data.messages,
        {
          id: "result",
          role: "assistant",
          parts: [{ type: "text", text: "Review complete." }],
        },
      ]);
      return new Response("data: [DONE]\n\n");
    },
  );
  const providers = {
    get: (id) => ({
      id,
      mcp: id !== "antigravity",
      checkReady: async () =>
        id === "grok" ? { message: "Not installed." } : null,
    }),
    list: () => [],
  };
  const service = createDelegationService({ catalog, scheduler, providers });
  service.setEndpoint("http://localhost");
  scheduler.setDelegation(service);
  await scheduler.submit({
    ...request("parent"),
    provider: "anthropic",
    permissionMode: "ask",
  });
  await until(() => Promise.resolve(parentScope), Boolean);
  const call = async (name, args) => {
    const response = await parentScope.tools[name].handler(args);
    return {
      ...JSON.parse(response.content[0].text),
      isError: Boolean(response.isError),
    };
  };
  const input = {
    key: "review",
    provider: "openai",
    model: "reviewer",
    prompt: "Review the change",
  };
  assert.equal(
    (await call("delegate_task", { ...input, permissionMode: "full-access" }))
      .isError,
    true,
  );
  assert.equal(
    (await call("delegate_task", { ...input, provider: "grok" })).isError,
    true,
  );
  const child = await call("delegate_task", input);
  assert.equal(child.isError, false);
  const latestChildEvent = () =>
    events
      .flatMap((event) => event.chats ?? [])
      .findLast((chat) => chat.id === child.childChatId);
  assert.equal(latestChildEvent().delegatedByChatId, "c");
  assert.equal((await call("delegate_task", input)).duplicate, true);
  assert.equal(
    (await call("delegate_task", { ...input, prompt: "Different work" }))
      .isError,
    true,
  );
  await until(
    () => scheduler.list(child.childChatId),
    (queue) => queue.runs[0]?.status === "completed",
  );
  assert.deepEqual((await scheduler.list("c")).delegatedTasks, [
    {
      id: child.id,
      title: "Task: Review the change",
      status: "completed",
      model: input.model,
      prompt: input.prompt,
      error: null,
    },
  ]);
  assert.equal(
    (await call("task_status", { id: child.id })).result,
    "Review complete.",
  );
  assert.equal((await call("task_status", { id: "unrelated" })).isError, true);
  // Catalog snapshots and ordinary edits carry the same Host-owned link.
  const stored = (await catalog.list()).chats.find(
    (chat) => chat.id === child.childChatId,
  );
  assert.equal(stored.delegatedByChatId, "c");
  await catalog.applyChanges({
    chats: [{ ...stored, title: "Reviewed", delegatedByChatId: "unrelated" }],
  });
  assert.equal(latestChildEvent().title, "Reviewed");
  assert.equal(latestChildEvent().delegatedByChatId, "c");
  assert.equal((await catalog.getChat(child.childChatId)).provider, "openai");
  assert.equal(
    (await catalog.getChat(child.childChatId)).permissionMode,
    "ask",
  );
  const token = parentScope.mcpServers[0].headers.Authorization;
  const mcpRequest = (method = "tools/list", params) =>
    new Request("http://localhost/api/mcp/orchestration", {
      method: "POST",
      headers: {
        Authorization: token,
        "content-type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  const listing = await (await service.handle(mcpRequest())).json();
  const task = listing.result.tools.find(
    (tool) => tool.name === "delegate_task",
  );
  assert.equal("permissionMode" in task.inputSchema.properties, false);
  const override = await service.handle(
    mcpRequest("tools/call", {
      name: "delegate_task",
      arguments: { ...input, key: "override", permissionMode: "full-access" },
    }),
  );
  assert.equal((await override.json()).result.isError, true);
  const restarted = createDelegationService({ catalog, scheduler, providers });
  assert.equal((await restarted.handle(mcpRequest())).status, 401);
  const nextScope = restarted.open(
    { id: "future-turn", chatId: "c", request: { provider: "anthropic" } },
    new AbortController().signal,
  );
  const savedResult = await nextScope.tools.task_status.handler({
    id: child.id,
  });
  assert.equal(
    JSON.parse(savedResult.content[0].text).result,
    "Review complete.",
  );
  nextScope.close();
  await scheduler.control({ chatId: "c", action: "stop" });
  assert.equal((await service.handle(mcpRequest())).status, 401);
  assert.equal(
    (await call("delegate_task", { ...input, key: "late" })).isError,
    true,
  );
});

test.each([
  { grantCeiling: undefined, expected: "full-access" },
  { grantCeiling: "auto-accept-edits", expected: "auto-accept-edits" },
  { grantCeiling: "ask", expected: "ask" },
])("a delegated review inherits $expected in its run and chat", async ({
  grantCeiling,
  expected,
}) => {
  const { catalog } = await setup();
  let parentScope;
  const executed = [];
  const { scheduler } = schedulerFor(
    catalog,
    async (data, { signal, orchestration }) => {
      executed.push(data);
      if (data.chatId === "c") {
        parentScope = orchestration;
        return new Response(
          new ReadableStream({
            start(controller) {
              signal.addEventListener("abort", () => controller.close(), {
                once: true,
              });
            },
          }),
        );
      }
      return new Response("data: [DONE]\n\n");
    },
  );
  const providers = {
    get: (id) => ({ checkReady: async () => null, id, mcp: true }),
    list: () => [],
  };
  const service = createDelegationService({ catalog, providers, scheduler });
  service.setEndpoint("http://localhost");
  scheduler.setDelegation(service);
  await scheduler.submit({
    ...request("parent"),
    grantCeiling,
    permissionMode: "full-access",
  });
  await until(() => Promise.resolve(parentScope), Boolean);
  const review = {
    key: "child",
    model: "worker",
    prompt: "Review the changes",
    provider: "anthropic",
  };
  const delegate = parentScope.tools.delegate_task.handler;
  const override = await delegate({ ...review, permissionMode: "ask" });
  assert.equal(override.isError, true);
  const response = await delegate(review);
  const child = JSON.parse(response.content[0].text);
  assert.equal(Boolean(response.isError), false);
  await until(
    () => scheduler.list(child.childChatId),
    (queue) => queue.runs[0]?.status === "completed",
  );
  const delegated = executed.find((data) => data.chatId === child.childChatId);
  assert.equal(delegated.grantCeiling, grantCeiling);
  assert.equal(delegated.permissionMode, expected);
  assert.equal(
    (await catalog.getChat(child.childChatId)).permissionMode,
    expected,
  );
  assert.equal(
    resolveRunRequest(delegated, { settings: DEFAULT_HOST_SETTINGS })
      .permissionMode,
    expected,
  );
  await scheduler.control({ action: "stop", chatId: "c" });
});

test("an unknown Antigravity model cannot leave behind a failed delegated task", async () => {
  const { catalog } = await setup();
  let parentScope;
  const { scheduler } = schedulerFor(
    catalog,
    async (data, { signal, orchestration }) => {
      if (data.chatId !== "c") {
        if (data.model === "gemini-neon") {
          throw new Error('invalid model selection (--model "gemini-neon")');
        }
        assert.equal(data.model, "gemini-4-neon-medium");
        return new Response("data: [DONE]\n\n");
      }
      parentScope = orchestration;
      return new Response(
        new ReadableStream({
          start(controller) {
            signal.addEventListener("abort", () => controller.close(), {
              once: true,
            });
          },
        }),
      );
    },
  );
  const models = [
    { id: "gemini-4-neon-medium", label: "Gemini 4 Neon (Medium)" },
  ];
  const providers = {
    get: (id) => ({
      ...getProvider(id),
      checkReady: async () => null,
      fetchModels: async () => ({ models }),
    }),
    list: () => [providers.get("openai"), providers.get("antigravity")],
  };
  scheduler.setDelegation(
    createDelegationService({ catalog, scheduler, providers }),
  );
  await scheduler.submit(request("parent"));
  await until(() => Promise.resolve(parentScope), Boolean);
  try {
    const input = {
      key: "review",
      provider: "antigravity",
      model: "gemini-neon",
      prompt: "Review the change",
    };
    const invalid = await parentScope.tools.delegate_task.handler(input);
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, /gemini-4-neon-medium/);
    assert.deepEqual(await catalog.runs.delegatedTasks("c"), []);

    const capabilities =
      await parentScope.tools.orchestration_capabilities.handler({
        provider: "antigravity",
      });
    assert.deepEqual(
      JSON.parse(capabilities.content[0].text)[0].models,
      models,
    );

    const corrected = await parentScope.tools.delegate_task.handler({
      ...input,
      model: models[0].id,
    });
    assert.equal(corrected.isError, undefined);
    const { childChatId } = JSON.parse(corrected.content[0].text);
    await until(
      () => scheduler.list(childChatId),
      (queue) => queue.runs[0]?.status === "completed",
    );
  } finally {
    await scheduler.control({ chatId: "c", action: "stop" });
  }
});

test("a late run Stop reaches only its children while the next run executes", async () => {
  const { catalog } = await setup();
  const children = new Map();
  const { scheduler, turns } = schedulerFor(
    catalog,
    async ({ chatId }, { runId, signal }) => {
      if (chatId === "c") {
        const child = await catalog.runs.mutateRunQueue({
          type: "delegate",
          chatId,
          id: runId,
          request: {
            key: "child",
            provider: "anthropic",
            model: "test",
            prompt: "Work",
          },
        });
        children.set(runId, child.childChatId);
        if (runId === "one") return new Response("data: [DONE]\n\n");
      }
      return new Response(
        new ReadableStream({
          start(controller) {
            if (signal.aborted) controller.close();
            else
              signal.addEventListener("abort", () => controller.close(), {
                once: true,
              });
          },
        }),
      );
    },
  );
  await scheduler.submit(request("one"));
  await scheduler.submit(request("two"));
  await until(async () => children.has("two"), Boolean);
  const childStatus = async (id) =>
    (await scheduler.list(children.get(id))).runs[0].status;
  // The Hub saw one live but its completion committed before Stop arrived.
  await scheduler.stopRun("c", "one");
  assert.equal(await childStatus("one"), "cancelled");
  assert.equal(await childStatus("two"), "queued");
  assert.equal(turns.isRunning("c"), true);
  assert.equal((await scheduler.list("c")).paused, false);
  await scheduler.stopRun("c", "two");
  assert.equal(await childStatus("two"), "cancelled");
  await until(
    () => catalog.getRun("two"),
    (run) => run.status === "cancelled",
  );
});

test("run Stop follows delegation through a finished task without stopping its chat", async () => {
  const { catalog } = await setup();
  let child;
  let grandchild;
  const { scheduler, turns } = schedulerFor(
    catalog,
    async ({ chatId }, { runId, signal }) => {
      if (runId === "follow-up") {
        return new Response(
          new ReadableStream({
            start(controller) {
              signal.addEventListener("abort", () => controller.close(), {
                once: true,
              });
            },
          }),
        );
      }
      const task = await catalog.runs.mutateRunQueue({
        type: "delegate",
        chatId,
        id: runId,
        request: {
          key: "child",
          provider: "anthropic",
          model: "test",
          prompt: "Work",
        },
      });
      if (chatId === "c") {
        child = task;
        scheduler.dispatch(child.childChatId);
        throw new Error("parent failed after delegation");
      }
      grandchild = task;
      return new Response("data: [DONE]\n\n");
    },
  );
  await scheduler.submit(request("one"));
  await until(
    () => catalog.getRun("one"),
    (run) => run.status === "failed",
  );
  await until(
    () => catalog.getRun(child.id),
    (run) => run.status === "completed",
  );
  await scheduler.submit({
    ...request("follow-up"),
    chatId: child.childChatId,
  });
  await until(async () => turns.isRunning(child.childChatId), Boolean);
  await scheduler.control({ chatId: "c", action: "retry", id: "one" });
  await scheduler.stopRun("c", "one");
  assert.equal((await catalog.getRun(grandchild.id)).status, "cancelled");
  assert.equal((await catalog.getRun(child.id)).status, "completed");
  assert.equal(turns.isRunning(child.childChatId), true);
  assert.equal((await scheduler.list(child.childChatId)).paused, false);
});

test("stopping a queued retry cancels children of its earlier attempt", async () => {
  const { catalog } = await setup();
  let child;
  const { scheduler } = schedulerFor(catalog, async () => {
    child = await catalog.runs.mutateRunQueue({
      type: "delegate",
      chatId: "c",
      id: "one",
      request: {
        key: "child",
        provider: "anthropic",
        model: "test",
        prompt: "Work",
      },
    });
    throw new Error("failed after delegation");
  });
  await scheduler.submit(request("one"));
  await until(
    () => catalog.getRun("one"),
    (run) => run.status === "failed",
  );
  await scheduler.control({ chatId: "c", action: "retry", id: "one" });
  await scheduler.stopRun("c", "one");
  assert.equal((await catalog.getRun(child.id)).status, "cancelled");
});

test("parent Stop reaches running descendants and cancels their queued work", async () => {
  const { catalog } = await setup();
  const scopes = new Map();
  const { scheduler } = schedulerFor(
    catalog,
    async (data, { signal, orchestration }) => {
      scopes.set(data.chatId, orchestration);
      return new Response(
        new ReadableStream({
          start(controller) {
            signal.addEventListener("abort", () => controller.close(), {
              once: true,
            });
          },
        }),
      );
    },
  );
  scheduler.setDelegation(
    createDelegationService({
      catalog,
      scheduler,
      providers: {
        get: (id) => ({ id, mcp: true, checkReady: async () => null }),
        list: () => [],
      },
    }),
  );
  await scheduler.submit(request("parent"));
  await until(() => Promise.resolve(scopes.has("c")), Boolean);
  const child = JSON.parse(
    (
      await scopes.get("c").tools.delegate_task.handler({
        key: "child",
        provider: "anthropic",
        model: "test",
        prompt: "Work",
      })
    ).content[0].text,
  );
  await until(() => Promise.resolve(scopes.has(child.id)), Boolean);
  await scheduler.submit({ ...request("follow-up"), chatId: child.id });
  await catalog.applyChanges({
    chats: [
      {
        ...(await catalog.getChat(child.id)),
        deletedAt: new Date().toISOString(),
      },
    ],
  });
  await scheduler.control({ chatId: "c", action: "stop" });
  await until(
    () => scheduler.list(child.id),
    (queue) => queue.runs[0].status === "cancelled",
  );
  const childQueue = await scheduler.list(child.id);
  assert.equal(childQueue.paused, true);
  // Parent stop cancels every queued child submission, including later follow-ups.
  assert.equal(childQueue.runs[1].status, "cancelled");
});
