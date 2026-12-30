// The contract every provider adapter writes through. These tests drive the
// turn's interface directly and read the chunks the client would receive.
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { resolveToolApproval } from "../tool-approvals.js";
import {
  createAgentTurn,
  formatTurnUsage,
  streamAgentTurn,
  turnObservers,
} from "./agent-turn.js";
import { TURN_STOP_GRACE_MS } from "./turn-output.js";
import { createTurnRegistry } from "./turn-registry.js";

const collect = (options = {}) => {
  const chunks = [];
  const turn = createAgentTurn({
    provider: "grok",
    label: "Grok Build",
    model: "grok-4",
    projectPath: "/proj",
    responseMessageMetadata: { createdAt: "t0", model: "grok-4" },
    writer: { merge: vi.fn(), write: (chunk) => chunks.push(chunk) },
    ...options,
  });
  return { chunks, turn };
};

const types = (chunks) => chunks.map((chunk) => chunk.type);

const readChunks = async (response) => {
  assert.equal(response.status, 200);
  return (await response.text())
    .split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)));
};

// ── prose ─────────────────────────────────────────────────────────────

test("auto-id prose shares one part per kind and switches kinds cleanly", () => {
  const { chunks, turn } = collect();
  // Written as they come; the output stage joins them (turn-output.js).
  turn.text("Hel");
  turn.text("lo");
  assert.deepEqual(types(chunks), ["text-start", "text-delta", "text-delta"]);
  assert.equal(chunks[1].id, chunks[2].id);

  turn.reasoning("hmm");
  assert.deepEqual(types(chunks).slice(3), [
    "text-end",
    "reasoning-start",
    "reasoning-delta",
  ]);

  turn.text("again");
  turn.closeText();
  assert.deepEqual(types(chunks).slice(6), [
    "reasoning-end",
    "text-start",
    "text-delta",
    "text-end",
  ]);
  assert.notEqual(chunks[0].id, chunks[7].id, "a new part after the switch");
});

test("auto-id parts opened in the same millisecond stay distinct", () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1);
  try {
    const { chunks, turn } = collect();
    turn.text("one");
    turn.reasoning("hmm");
    turn.text("two");
    turn.closeText();
    const deltas = chunks.filter((chunk) => chunk.type === "text-delta");
    assert.deepEqual(
      deltas.map((chunk) => chunk.delta),
      ["one", "two"],
    );
    assert.notEqual(deltas[0].id, deltas[1].id);
  } finally {
    now.mockRestore();
  }
});

test("a streamed turn joins each part's deltas into fewer chunks", async () => {
  const response = streamAgentTurn({
    execute: async (turn) => {
      for (const delta of ["a", "b", "c"]) turn.text(delta, "item-1");
      turn.toolStart({ input: {}, toolCallId: "t1", toolName: "Bash" });
      for (const delta of ["d", "e"]) turn.text(delta, "item-2");
    },
    label: "Test",
    messages: [],
    model: "m",
    projectPath: "/p",
    provider: "openai",
  });

  const deltas = (await readChunks(response))
    .filter((chunk) => chunk.type === "text-delta")
    .map((chunk) => [chunk.id, chunk.delta]);
  assert.deepEqual(deltas, [
    ["item-1", "abc"],
    ["item-2", "de"],
  ]);
});

test("explicit-id prose writes immediately, ends on request, and stays ended", () => {
  const { chunks, turn } = collect();
  turn.text("a", "item-1");
  turn.reasoning("b", "item-2");
  turn.text("c", "item-1");
  turn.endText("item-1");
  turn.text("late", "item-1");
  turn.endText("item-2", "reasoning");

  assert.deepEqual(
    chunks.map((chunk) => [chunk.type, chunk.id]),
    [
      ["text-start", "item-1"],
      ["text-delta", "item-1"],
      ["reasoning-start", "item-2"],
      ["reasoning-delta", "item-2"],
      ["text-delta", "item-1"],
      ["text-end", "item-1"],
      ["reasoning-end", "item-2"],
    ],
  );
  assert.equal(turn.hasEndedText("item-1"), true);
});

test("the output cap truncates, ends the part, and says so once", () => {
  const { chunks, turn } = collect({ maxTextChars: 5 });
  turn.text("1234567", "p");
  turn.text("more", "p");
  assert.equal(turn.textLimited, true);
  assert.equal(chunks.find((c) => c.type === "text-delta").delta, "12345");
  const notice = chunks.filter((c) => c.id === "grok-output-limit");
  assert.deepEqual(types(notice), ["text-start", "text-delta", "text-end"]);
  assert.match(notice[1].delta, /Grok Build output stopped after 5 characters/);
  assert.equal(
    chunks.filter((c) => c.type === "text-delta").length,
    2,
    "nothing after the cap",
  );
});

// ── tools ─────────────────────────────────────────────────────────────

test("a tool starts once, completes once, and ends the prose it interrupts", () => {
  vi.useFakeTimers();
  try {
    const { chunks, turn } = collect();
    turn.text("before");
    assert.equal(
      turn.toolStart({
        input: { command: "ls" },
        title: "Command",
        toolCallId: "call-1",
        toolName: "runCommand",
      }),
      true,
    );
    assert.equal(
      turn.toolStart({ toolCallId: "call-1", toolName: "x" }),
      false,
    );
    assert.equal(turn.toolOutput("call-1", { output: "ok" }), true);
    assert.equal(turn.toolError("call-1", "late"), false);

    assert.deepEqual(types(chunks), [
      "text-start",
      "text-delta",
      "text-end",
      "tool-input-start",
      "tool-input-available",
      "tool-output-available",
    ]);
    assert.deepEqual(chunks[4], {
      dynamic: true,
      input: { command: "ls" },
      providerExecuted: true,
      title: "Command",
      toolCallId: "call-1",
      toolMetadata: { kind: "command" },
      toolName: "runCommand",
      type: "tool-input-available",
    });
    assert.deepEqual(chunks[3].toolMetadata, { kind: "command" });
    assert.equal(turn.toolStart({ toolCallId: "", toolName: "x" }), false);
  } finally {
    vi.useRealTimers();
  }
});

test("a tool is stamped with the kind its adapter passes, else its name's", () => {
  const { chunks, turn } = collect();
  turn.toolStart({ kind: "write", toolCallId: "a", toolName: "patchFiles" });
  turn.toolStart({ toolCallId: "b", toolName: "Read" });
  turn.toolStart({ kind: "nonsense", toolCallId: "c", toolName: "Grep" });
  turn.toolStart({ toolCallId: "d", toolName: "mcp__github__list_issues" });
  turn.toolStart({ toolCallId: "e", toolName: "somethingElse" });

  const kinds = Object.fromEntries(
    chunks
      .filter((chunk) => chunk.type === "tool-input-available")
      .map((chunk) => [chunk.toolCallId, chunk.toolMetadata?.kind ?? null]),
  );
  assert.deepEqual(kinds, {
    a: "write",
    b: "read",
    c: "search",
    d: "mcp",
    e: null,
  });
  assert.equal(
    "toolMetadata" in chunks.find((chunk) => chunk.toolCallId === "e"),
    false,
    "a tool of no known kind carries no metadata",
  );
});

test("tools in a merged stream are stamped with their kind", async () => {
  const merged = [];
  const turn = createAgentTurn({
    provider: "anthropic",
    writer: {
      merge: (stream) => merged.push(stream),
      write: () => {},
    },
  });
  turn.merge(
    new ReadableStream({
      start(controller) {
        for (const chunk of [
          { id: "t", type: "text-start" },
          { toolCallId: "1", toolName: "Bash", type: "tool-input-start" },
          {
            input: { command: "ls" },
            toolCallId: "1",
            toolName: "Bash",
            type: "tool-input-available",
          },
          {
            toolCallId: "2",
            toolMetadata: { kind: "read", source: "sdk" },
            toolName: "Bash",
            type: "tool-input-start",
          },
          { toolCallId: "3", toolName: "Unknown", type: "tool-input-start" },
          { output: "ok", toolCallId: "1", type: "tool-output-available" },
        ]) {
          controller.enqueue(chunk);
        }
        controller.close();
      },
    }),
  );

  const chunks = [];
  for await (const chunk of merged[0]) {
    chunks.push(chunk);
  }
  assert.deepEqual(
    chunks.map((chunk) => chunk.toolMetadata ?? null),
    [
      null,
      { kind: "command" },
      { kind: "command" },
      { kind: "read", source: "sdk" },
      null,
      null,
    ],
  );
});

test("an approval stamps the tool it shows", async () => {
  const { chunks, turn } = collect();
  const controller = new AbortController();
  const pending = turn
    .approval({
      kind: "question",
      signal: controller.signal,
      toolCallId: "q",
      toolName: "ask-user-question",
    })
    .catch(() => {});
  assert.deepEqual(
    chunks.find((chunk) => chunk.type === "tool-input-available").toolMetadata,
    { kind: "question" },
  );
  controller.abort();
  await pending;
});

test("a failed tool reports its error text with a label fallback", () => {
  const { chunks, turn } = collect();
  turn.toolStart({ toolCallId: "c", toolName: "readFile" });
  turn.toolError("c");
  assert.equal(chunks.at(-1).errorText, "Grok Build tool failed.");
});

// ── approvals ─────────────────────────────────────────────────────────

test("an approval shows the tool, carries the provider-scoped id, and resolves with the answer", async () => {
  const { chunks, turn } = collect();
  const pending = turn.approval({
    input: { command: "rm -rf build" },
    title: "Command",
    toolCallId: "call-9",
    toolName: "runCommand",
  });
  const request = chunks.find((c) => c.type === "tool-approval-request");
  assert.deepEqual(request, {
    approvalId: "grok:call-9",
    toolCallId: "call-9",
    type: "tool-approval-request",
  });
  assert.deepEqual(types(chunks).slice(0, 2), [
    "tool-input-start",
    "tool-input-available",
  ]);

  const outcome = await resolveToolApproval({
    approved: true,
    id: "grok:call-9",
    reason: null,
    scope: "session",
  });
  assert.deepEqual(outcome, { handled: true, provider: "grok", status: "ok" });
  assert.deepEqual(await pending, {
    approved: true,
    id: "grok:call-9",
    reason: null,
    scope: "session",
  });
});

test("an approval is refused when its signal aborts", async () => {
  const controller = new AbortController();
  const { turn } = collect();
  const pending = turn.approval({
    signal: controller.signal,
    toolCallId: "call-2",
    toolName: "writeFile",
  });
  controller.abort();
  const response = await pending;
  assert.equal(response.approved, false);
  assert.equal(response.reason, "Permission request was cancelled.");
});

// ── plans, compaction, metadata ───────────────────────────────────────

test("plans are found in nested payloads and todo-style tools", () => {
  const { chunks, turn } = collect();
  assert.equal(turn.todos({ explanation: "why", plan: [{ step: "a" }] }), true);
  assert.equal(turn.todos({ nothing: true }), false);
  assert.equal(
    turn.todosFromTool({ name: "update_plan", arguments: '{"todos":[1]}' }),
    true,
  );
  assert.equal(turn.todosFromTool({ name: "shell" }), false);
  assert.deepEqual(chunks[0], {
    data: { explanation: "why", todos: [{ step: "a" }] },
    id: "todos",
    type: "data-todos",
  });
  assert.deepEqual(chunks[1].data, { explanation: null, todos: [1] });
});

test("context compaction is one data part per id", () => {
  const { chunks, turn } = collect();
  assert.equal(turn.compaction("c1", "compacting"), true);
  assert.equal(turn.compaction("c1", "compacted"), true);
  assert.equal(turn.compaction("", "compacted"), false);
  assert.deepEqual(chunks, [
    {
      data: { state: "compacting" },
      id: "c1",
      type: "data-context-compaction",
    },
    { data: { state: "compacted" }, id: "c1", type: "data-context-compaction" },
  ]);
});

test("session identity is stamped once and carried by later metadata", () => {
  const { chunks, turn } = collect({ modelSpeed: "fast" });
  turn.session("sess-1");
  turn.session("sess-1");
  turn.session("  ");
  turn.usage(
    {
      inputTokens: 10,
      outputTokens: 4,
      reasoningTokens: 1,
      cacheReadTokens: 3,
    },
    200_000,
  );

  assert.equal(chunks.length, 2);
  assert.deepEqual(chunks[0].messageMetadata, {
    createdAt: "t0",
    provider: "grok",
    model: "grok-4",
    remoteConversationId: "sess-1",
    remoteConversationModel: "grok-4",
    remoteConversationModelSpeed: "fast",
    remoteConversationProjectPath: "/proj",
  });
  assert.equal(chunks[1].messageMetadata.contextWindow, 200_000);
  assert.deepEqual(chunks[1].messageMetadata.usage, {
    cachedInputTokens: 3,
    inputTokenDetails: { cacheReadTokens: 3 },
    inputTokens: 10,
    outputTokenDetails: { reasoningTokens: 1 },
    outputTokens: 4,
    reasoningTokens: 1,
  });
});

test("how the turn started is reported once, and the host's answer rides on every later metadata", () => {
  const starts = [];
  const { chunks, turn } = collect({
    onSessionStart: (start) => {
      starts.push(start);
      return { contextTransfer: { strategy: "reconstructed" } };
    },
  });
  // Ids alone (a Codex sub-thread, a repeated report) say nothing about it.
  turn.session("sess-1");
  turn.session("sess-1", { resumed: false, reason: "The session is gone." });
  turn.session("sess-2", { resumed: true });
  turn.usage({ inputTokens: 1, outputTokens: 1 });

  assert.deepEqual(starts, [
    { resumed: false, reason: "The session is gone." },
  ]);
  assert.equal(chunks.length, 4);
  assert.equal(chunks[0].messageMetadata.contextTransfer, undefined);
  for (const chunk of chunks.slice(1))
    assert.deepEqual(chunk.messageMetadata.contextTransfer, {
      strategy: "reconstructed",
    });
  assert.equal(chunks[3].messageMetadata.remoteConversationId, "sess-2");
});

test("a start reported without a session id, or with no observer, still counts once", () => {
  const { chunks, turn } = collect();
  turn.session(null, { emit: false, resumed: false });
  turn.session("sess-1", { resumed: true });
  assert.equal(chunks.length, 1);
  assert.equal(chunks[0].messageMetadata.contextTransfer, undefined);
  assert.equal(chunks[0].messageMetadata.remoteConversationId, "sess-1");
});

test("usage formatting passes an AI SDK usage object through and drops junk", () => {
  const sdkUsage = { inputTokens: { total: 1 }, outputTokens: { total: 2 } };
  assert.equal(formatTurnUsage(sdkUsage), sdkUsage);
  assert.equal(formatTurnUsage(null), null);
  assert.deepEqual(formatTurnUsage({ inputTokens: 1, outputTokens: 2 }), {
    inputTokens: 1,
    outputTokens: 2,
  });
});

// ── the stream ────────────────────────────────────────────────────────

test("Stop releases a stalled provider and finalizes its partial transcript", async () => {
  vi.useFakeTimers();
  let release;
  let finalMessage;
  let ended = false;
  const turns = createTurnRegistry();
  try {
    const response = await turns.start({
      chatId: "stalled",
      run: (abortSignal) =>
        turnObservers.run(
          {
            onMessage: (message, { final }) => {
              if (final) finalMessage = message;
            },
            onEnd: () => {
              ended = true;
            },
          },
          () =>
            streamAgentTurn({
              abortSignal,
              provider: "grok",
              messages: [],
              execute: async (turn) => {
                turn.text("Partial answer");
                await new Promise((resolve) => {
                  release = resolve;
                });
              },
            }),
        ),
    });
    const reading = readChunks(response);
    turns.stop("stalled");
    await vi.advanceTimersByTimeAsync(TURN_STOP_GRACE_MS - 1);
    assert.equal(turns.isRunning("stalled"), true);
    await vi.advanceTimersByTimeAsync(1);
    await reading;
    assert.equal(turns.isRunning("stalled"), false);
    assert.equal(ended, true);
    assert.equal(finalMessage.parts[0].text, "Partial answer");
    const next = await turns.start({
      chatId: "stalled",
      run: () => new Response("next turn"),
    });
    assert.equal(await next.text(), "next turn");
    release();
    await vi.runAllTimersAsync();
    assert.equal(vi.getTimerCount(), 0);
  } finally {
    release?.();
    vi.useRealTimers();
  }
});

test("streamAgentTurn starts before request metadata, closes parts, and formats errors", async () => {
  const response = streamAgentTurn({
    provider: "opencode",
    label: "OpenCode",
    messages: [],
    model: "m",
    projectPath: "/p",
    responseMessageMetadata: { createdAt: "t0" },
    execute: async (turn) => {
      turn.text("hi", "x");
      throw new Error("boom");
    },
  });
  const chunks = await readChunks(response);
  assert.deepEqual(types(chunks).slice(0, 4), [
    "start",
    "message-metadata",
    "text-start",
    "text-delta",
  ]);
  assert.deepEqual(chunks[1].messageMetadata, {
    createdAt: "t0",
    provider: "opencode",
  });
  assert.ok(types(chunks).includes("text-end"), "open parts are closed");
  assert.equal(chunks.find((c) => c.type === "error").errorText, "boom");
});

test("streamAgentTurn drops an error raised after the client aborted", async () => {
  const controller = new AbortController();
  const response = streamAgentTurn({
    abortSignal: controller.signal,
    provider: "grok",
    messages: [],
    execute: async () => {
      controller.abort();
      throw new Error("ignored");
    },
  });
  const chunks = await readChunks(response);
  assert.equal(
    chunks.some((c) => c.type === "error"),
    false,
  );
});

test("streamAgentTurn hands execute the turn's lifetime: Stop reaches it, and the turn ends when the adapter ends it", async () => {
  const controller = new AbortController();
  const order = [];
  const response = streamAgentTurn({
    abortSignal: controller.signal,
    provider: "codex",
    messages: [],
    execute: (turn, life) => {
      life.defer(() => order.push("cleanup"));
      life.onAbort(() => {
        order.push("stop");
        // An interrupt the provider confirms a little later.
        setTimeout(() => {
          order.push("confirmed");
          life.done();
        }, 5);
      });
      turn.text("working", "x");
      controller.abort();
      return life.settled;
    },
  });
  const chunks = await readChunks(response);
  assert.deepEqual(order, ["stop", "confirmed", "cleanup"]);
  assert.equal(chunks.find((c) => c.type === "text-delta").delta, "working");
  assert.ok(types(chunks).includes("text-end"), "open parts are closed");
});

// ── images ────────────────────────────────────────────────────────────

const imageTurn = (images, execute) =>
  turnObservers.run({ images, onMessage: () => {} }, async () =>
    readChunks(
      streamAgentTurn({
        provider: "openai",
        label: "Codex",
        messages: [],
        execute,
      }),
    ),
  );

const makeImage = (turn, id = "img") => {
  turn.toolStart({ toolCallId: id, toolName: "generateImage" });
  turn.imageOutput(id, { path: "/session/1.png", prompt: "A fox" });
};

test("a collection's image is saved before the turn ends, and named in its output", async () => {
  const chunks = await imageTurn(
    {
      save: async (source, prompt) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return `${prompt} from ${source}`;
      },
      findNew: async () => ["other.png"],
    },
    async (turn) => makeImage(turn),
  );
  const outputs = chunks.filter((c) => c.type === "tool-output-available");
  assert.deepEqual(
    outputs.map((c) => c.output),
    [
      {
        file: "A fox from /session/1.png",
        path: "/session/1.png",
        prompt: "A fox",
      },
      { file: "other.png" },
    ],
  );
  assert.deepEqual(
    chunks
      .filter((c) => c.type === "tool-input-available")
      .map((c) => c.toolMetadata.kind),
    ["image", "image"],
  );
});

test("an image made before the provider failed is still reported", async () => {
  const chunks = await imageTurn(
    { save: async () => "fox.png", findNew: async () => [] },
    async (turn) => {
      makeImage(turn);
      throw new Error("boom");
    },
  );
  assert.ok(chunks.some((c) => c.output?.file === "fox.png"));
  assert.ok(chunks.some((c) => c.type === "error"));
});

test("an image that cannot be saved is a failed tool, not a failed turn", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const chunks = await imageTurn(
    {
      save: async () => {
        throw new Error("disk full");
      },
      findNew: async () => {
        throw new Error("gone");
      },
    },
    async (turn) => makeImage(turn),
  );
  warn.mockRestore();
  assert.match(
    chunks.find((c) => c.type === "tool-output-error").errorText,
    /could not be saved/,
  );
  assert.ok(!chunks.some((c) => c.type === "error"));
});

test("outside a collection an image's output is where the agent left it", () => {
  const { chunks, turn } = collect();
  makeImage(turn);
  assert.deepEqual(chunks.at(-1).output, {
    path: "/session/1.png",
    prompt: "A fox",
  });
});
