import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, test, vi } from "vitest";
import { streamCodexAppServerResponse } from "./codex-app-server.js";
import { getCodexAppServerClient } from "./codex-app-server-client.js";
import {
  describeGoal,
  describeMcpServers,
  describeRateLimits,
  INIT_PROMPT,
  startCodexCommand,
} from "./codex-commands.js";

// Only the native JSON-RPC transport is replaced; the adapter and the turn
// writer run unchanged.
vi.mock("./codex-app-server-client.js", () => ({
  getCodexAppServerClient: vi.fn(),
  onCodexSkillsChanged: () => () => {},
}));

const goal = (status, extra = {}) => ({
  createdAt: 1,
  objective: "Ship the release",
  status,
  threadId: "root",
  timeUsedSeconds: 3,
  tokenBudget: null,
  tokensUsed: 1200,
  updatedAt: 2,
  ...extra,
});

let notify;
let outbound;
let goalReplies;
beforeEach(() => {
  outbound = [];
  goalReplies = {
    "thread/goal/get": { goal: null },
    "thread/goal/set": { goal: goal("active") },
  };
  getCodexAppServerClient.mockResolvedValue({
    hasThread: () => false,
    sendResponse: () => {},
    registerThread: (_id, handlers) => {
      notify = handlers.onMessage;
      return () => {};
    },
    sendRequest: async (method, params) => {
      outbound.push({ method, params });
      if (method === "thread/start") return { thread: { id: "root" } };
      if (method in goalReplies) return goalReplies[method];
      if (method === "turn/interrupt") return {};
      if (method === "turn/start") return { turn: { id: "t1" } };
      throw new Error(`Unexpected native request: ${method}`);
    },
  });
});

const until = async (predicate) => {
  for (let i = 0; i < 200 && !predicate(); i++)
    await new Promise((resolve) => setTimeout(resolve, 1));
  assert.ok(predicate());
};

const startCommand = (agentCommand, signal = new AbortController().signal) =>
  streamCodexAppServerResponse({
    abortSignal: signal,
    agentCommand,
    messages: [
      {
        id: "u",
        parts: [{ text: `/${agentCommand.name}`, type: "text" }],
        role: "user",
      },
    ],
    model: "test",
    permissionMode: "ask",
    projectPath: "/work",
  });

const fakeClient = (replies) => {
  const sent = [];
  return {
    sendRequest: async (method, params) => {
      sent.push({ method, params });
      return replies[method] ?? {};
    },
    sent,
  };
};

test("goal subcommands map to the goal requests, with the user as origin", async () => {
  const client = fakeClient({
    "thread/goal/get": { goal: null },
    "thread/goal/set": { goal: goal("paused") },
  });
  const run = (args) =>
    startCodexCommand({
      client,
      command: { arguments: args, name: "goal" },
      threadId: "root",
    });

  assert.deepEqual(await run(""), { kind: "reply", text: "No goal is set." });
  assert.equal((await run("pause")).kind, "reply");
  assert.deepEqual(await run("clear"), {
    kind: "reply",
    text: "Goal cleared.",
  });
  assert.equal((await run("resume")).kind, "goal");
  assert.equal((await run("Ship the release")).kind, "goal");

  assert.deepEqual(
    client.sent.map(({ method, params }) => [method, params]),
    [
      ["thread/goal/get", { threadId: "root" }],
      [
        "thread/goal/set",
        { origin: "user", status: "paused", threadId: "root" },
      ],
      ["thread/goal/clear", { origin: "user", threadId: "root" }],
      [
        "thread/goal/set",
        { origin: "user", status: "active", threadId: "root" },
      ],
      [
        "thread/goal/set",
        {
          objective: "Ship the release",
          origin: "user",
          status: "active",
          threadId: "root",
        },
      ],
    ],
  );
});

test("review targets uncommitted changes, or the instructions given", async () => {
  const client = fakeClient({ "review/start": { turn: { id: "t1" } } });
  const review = (args) =>
    startCodexCommand({
      client,
      command: { arguments: args, name: "review" },
      threadId: "root",
    });
  assert.deepEqual(await review(""), { kind: "turn", turnId: "t1" });
  await review("look at the auth module");
  assert.deepEqual(
    client.sent.map(({ params }) => params.target),
    [
      { type: "uncommittedChanges" },
      { instructions: "look at the auth module", type: "custom" },
    ],
  );
});

test("describeGoal names the status in words and the tokens used", () => {
  assert.equal(
    describeGoal(goal("budgetLimited", { tokenBudget: 5000 })),
    "Goal: Ship the release\nStatus: stopped: its token budget is used up\nTokens used: 1,200 of 5,000",
  );
});

test("a goal turn follows every Codex turn until the goal is complete", async () => {
  let ended = false;
  const result = startCommand({ arguments: "Ship the release", name: "goal" })
    .text()
    .then((text) => {
      ended = true;
      return text;
    });
  await until(() =>
    outbound.some((frame) => frame.method === "thread/goal/set"),
  );
  // Codex starts the goal's turns itself: Dream never calls turn/start.
  for (const [index, words] of ["First pass", "Second pass"].entries()) {
    notify({
      method: "turn/started",
      params: { threadId: "root", turn: { id: `turn-${index}` } },
    });
    notify({
      method: "item/started",
      params: { item: { id: `msg-${index}`, type: "agentMessage" } },
    });
    notify({
      method: "item/agentMessage/delta",
      params: { delta: words, itemId: `msg-${index}` },
    });
    notify({
      method: "item/completed",
      params: { item: { id: `msg-${index}`, type: "agentMessage" } },
    });
    if (index === 1) {
      notify({
        method: "thread/goal/updated",
        params: { goal: goal("complete"), threadId: "root" },
      });
    }
    notify({
      method: "turn/completed",
      params: {
        threadId: "root",
        turn: { id: `turn-${index}`, status: "completed" },
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(ended, index === 1, `ended after turn ${index}`);
  }

  const text = await result;
  assert.match(text, /First pass/);
  assert.match(text, /Second pass/);
  assert.match(text, /Status: complete/);
  assert.ok(!outbound.some((frame) => frame.method === "turn/start"));
  assert.deepEqual(
    outbound.find((frame) => frame.method === "thread/start").params.ephemeral,
    false,
  );
});

test("Stop pauses the goal before interrupting its turn", async () => {
  const controller = new AbortController();
  const result = startCommand(
    { arguments: "Ship the release", name: "goal" },
    controller.signal,
  ).text();
  await until(() =>
    outbound.some((frame) => frame.method === "thread/goal/set"),
  );
  notify({
    method: "turn/started",
    params: { threadId: "root", turn: { id: "turn-0" } },
  });
  goalReplies["thread/goal/set"] = { goal: goal("paused") };
  controller.abort();
  await until(() =>
    outbound.some((frame) => frame.method === "turn/interrupt"),
  );
  notify({
    method: "turn/completed",
    params: { threadId: "root", turn: { id: "turn-0", status: "interrupted" } },
  });

  await result;
  const methods = outbound.map((frame) => frame.method);
  assert.ok(
    methods.lastIndexOf("thread/goal/set") < methods.indexOf("turn/interrupt"),
  );
  assert.deepEqual(outbound.at(-2).params, {
    origin: "user",
    status: "paused",
    threadId: "root",
  });
});

test("a goal status command answers at once, without a turn", async () => {
  const text = await startCommand({ arguments: "", name: "goal" }).text();
  assert.match(text, /No goal is set\./);
  assert.deepEqual(
    outbound.map((frame) => frame.method),
    ["thread/start", "thread/goal/get"],
  );
});

test("a command on a chat whose thread is gone is refused", async () => {
  const response = streamCodexAppServerResponse({
    abortSignal: new AbortController().signal,
    agentCommand: { arguments: "", name: "compact" },
    messages: [
      { id: "u1", parts: [{ text: "Hi", type: "text" }], role: "user" },
      { id: "a1", parts: [{ text: "Hello", type: "text" }], role: "assistant" },
      { id: "u2", parts: [{ text: "/compact", type: "text" }], role: "user" },
    ],
    model: "test",
    permissionMode: "ask",
    projectPath: "/work",
  });
  const text = await response.text();
  assert.match(text, /needs the agent's own session/);
  assert.ok(!outbound.some((frame) => frame.method === "thread/compact/start"));
});

test("status reads the account's usage limits", async () => {
  const client = fakeClient({
    "account/rateLimits/read": {
      rateLimitResetCredits: { availableCount: 2 },
      rateLimitsByLimitId: {
        codex: {
          credits: { balance: "0", hasCredits: false, unlimited: false },
          limitId: "codex",
          planType: "prolite",
          primary: {
            resetsAt: null,
            usedPercent: 24,
            windowDurationMins: 10_080,
          },
          secondary: {
            resetsAt: null,
            usedPercent: 61.4,
            windowDurationMins: 300,
          },
        },
      },
    },
  });
  const started = await startCodexCommand({
    client,
    command: { arguments: "", name: "status" },
    projectPath: "/work",
    threadId: "root",
  });
  assert.deepEqual(started, {
    kind: "reply",
    text: "Plan: prolite\nWeekly limit: 24% used\n5-hour limit: 61% used\nLimit resets available: 2",
  });
  assert.equal(describeRateLimits({}), "Codex reported no usage limits.");
});

test("mcp lists every page of the thread's servers, one line each", async () => {
  const pages = [
    {
      data: [
        {
          name: "browser",
          runtimeStatus: "connected",
          tools: { a: {}, b: {} },
        },
        { name: "axiom", runtimeStatus: "authenticationRequired", tools: {} },
      ],
      nextCursor: "next",
    },
    {
      data: [{ name: "old", runtimeStatus: null, toolsError: "boom" }],
      nextCursor: null,
    },
  ];
  const sent = [];
  const client = {
    sendRequest: async (method, params) => {
      assert.equal(method, "mcpServerStatus/list");
      sent.push(params);
      return pages.shift();
    },
  };
  const started = await startCodexCommand({
    client,
    command: { arguments: "", name: "mcp" },
    projectPath: "/work",
    threadId: "root",
  });
  assert.equal(
    started.text,
    "browser: connected, 2 tools\naxiom: needs sign-in\nold: failed",
  );
  assert.deepEqual(
    sent.map((params) => [params.threadId, params.cursor]),
    [
      ["root", undefined],
      ["root", "next"],
    ],
  );
  assert.equal(describeMcpServers([]), "Codex has no MCP servers.");
});

test("init writes AGENTS.md through an ordinary turn, unless there is one", async () => {
  const projectPath = mkdtempSync(path.join(tmpdir(), "dream-init-"));
  const init = () =>
    startCodexCommand({
      client: fakeClient({}),
      command: { arguments: "", name: "init" },
      projectPath,
      threadId: "root",
    });
  assert.deepEqual(await init(), { kind: "prompt", text: INIT_PROMPT });
  writeFileSync(path.join(projectPath, "AGENTS.md"), "# Guide\n");
  assert.equal((await init()).kind, "reply");
});

test("an init turn sends its prompt in place of the typed command", async () => {
  const projectPath = mkdtempSync(path.join(tmpdir(), "dream-init-"));
  const response = streamCodexAppServerResponse({
    abortSignal: new AbortController().signal,
    agentCommand: { arguments: "", name: "init" },
    messages: [
      { id: "u", parts: [{ text: "/init", type: "text" }], role: "user" },
    ],
    model: "test",
    permissionMode: "ask",
    projectPath,
  });
  const text = response.text();
  await until(() => outbound.some((frame) => frame.method === "turn/start"));
  const sentText = outbound.find((frame) => frame.method === "turn/start")
    .params.input[0].text;
  assert.match(sentText, /Create an AGENTS\.md file/);
  assert.doesNotMatch(sentText, /\/init/);
  notify({
    method: "turn/completed",
    params: { threadId: "root", turn: { id: "t1", status: "completed" } },
  });
  await text;
});
