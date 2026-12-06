import assert from "node:assert/strict";
import { test } from "vitest";
import {
  runClaudeCommandTurn,
  translateClaudeSdkMessage,
} from "./claude-command-turn.js";
import { createTurnLifetime } from "./turn-lifetime.js";

const createRecordingTurn = () => {
  const calls = [];
  const record =
    (name) =>
    (...args) => {
      calls.push([name, ...args]);
    };
  return {
    calls,
    endText: record("endText"),
    metadata: record("metadata"),
    reasoning: record("reasoning"),
    session: record("session"),
    text: record("text"),
    toolError: record("toolError"),
    toolOutput: record("toolOutput"),
    toolStart: record("toolStart"),
    usage: record("usage"),
  };
};

const assistant = (content, extra = {}) => ({
  message: { content, id: "msg-1", model: "claude-test", role: "assistant" },
  parent_tool_use_id: null,
  session_id: "session-1",
  type: "assistant",
  uuid: "uuid-1",
  ...extra,
});

const result = (extra = {}) => ({
  is_error: false,
  session_id: "session-1",
  subtype: "success",
  type: "result",
  usage: {
    cache_read_input_tokens: 10,
    input_tokens: 5,
    output_tokens: 7,
  },
  ...extra,
});

test("assistant text, thinking and tools reach the turn; Claude Code's own user text does not", () => {
  const turn = createRecordingTurn();
  translateClaudeSdkMessage(
    turn,
    assistant([
      { thinking: "Plan", type: "thinking" },
      { text: "Goal set", type: "text" },
      {
        id: "tool-1",
        input: { command: "ls" },
        name: "Bash",
        type: "tool_use",
      },
    ]),
  );
  translateClaudeSdkMessage(turn, {
    message: {
      content: [
        {
          content: [{ text: "a.txt", type: "text" }],
          tool_use_id: "tool-1",
          type: "tool_result",
        },
        { text: "Stop hook feedback: keep going", type: "text" },
      ],
      role: "user",
    },
    parent_tool_use_id: null,
    session_id: "session-1",
    type: "user",
  });
  // A subagent's message is its own.
  translateClaudeSdkMessage(
    turn,
    assistant([{ text: "inside a subagent", type: "text" }], {
      parent_tool_use_id: "tool-9",
    }),
  );

  const names = turn.calls.map(([name]) => name);
  assert.deepEqual(
    names.filter((name) => name !== "session"),
    [
      "metadata",
      "reasoning",
      "endText",
      "text",
      "endText",
      "toolStart",
      "toolOutput",
    ],
  );
  assert.deepEqual(
    turn.calls.find(([name]) => name === "toolOutput"),
    ["toolOutput", "tool-1", "a.txt"],
  );
  assert.ok(!JSON.stringify(turn.calls).includes("Stop hook feedback"));
  assert.ok(!JSON.stringify(turn.calls).includes("inside a subagent"));
});

test("a synthetic answer is shown without a native message id", () => {
  const turn = createRecordingTurn();
  translateClaudeSdkMessage(
    turn,
    assistant([{ text: "Context: 12%", type: "text" }], {
      message: {
        content: [{ text: "Context: 12%", type: "text" }],
        id: "synthetic",
        model: "<synthetic>",
      },
    }),
  );
  assert.ok(!turn.calls.some(([name]) => name === "metadata"));
  assert.ok(
    turn.calls.some(
      ([name, text]) => name === "text" && text === "Context: 12%",
    ),
  );
});

test("the command is the query's only user message, sent raw, and the result ends the turn", async () => {
  const turn = createRecordingTurn();
  const life = createTurnLifetime(new AbortController().signal);
  let sent = null;
  let options = null;
  const runQuery = ({ options: given, prompt }) => {
    options = given;
    return (async function* () {
      for await (const message of prompt) {
        sent = message;
        break;
      }
      yield assistant([{ text: "Goal set: tests pass", type: "text" }]);
      yield result();
    })();
  };

  await runClaudeCommandTurn({
    life,
    options: { cwd: "/work", resume: "session-1" },
    prompt: "/goal tests pass",
    runQuery,
    turn,
  });
  await life.settled;

  assert.deepEqual(sent.message.content, [
    { text: "/goal tests pass", type: "text" },
  ]);
  assert.equal(options.resume, "session-1");
  assert.ok(options.abortController instanceof AbortController);
  assert.deepEqual(
    turn.calls.find(([name]) => name === "usage"),
    ["usage", { cacheReadTokens: 10, inputTokens: 15, outputTokens: 7 }],
  );
});

test("an error result fails the turn with Claude Code's reason", async () => {
  const life = createTurnLifetime(new AbortController().signal);
  await runClaudeCommandTurn({
    life,
    options: {},
    prompt: "/goal",
    runQuery: () =>
      (async function* () {
        yield result({
          errors: ["Unknown skill: nope"],
          is_error: true,
          subtype: "error_during_execution",
        });
      })(),
    turn: createRecordingTurn(),
  });
  await assert.rejects(life.settled, /Unknown skill: nope/);
});

test("Stop ends the query and the turn", async () => {
  const controller = new AbortController();
  const life = createTurnLifetime(controller.signal);
  let given = null;
  const running = runClaudeCommandTurn({
    life,
    options: {},
    prompt: "/goal",
    runQuery: ({ options }) => {
      given = options;
      return (async function* () {
        await new Promise((resolve) =>
          options.abortController.signal.addEventListener("abort", resolve),
        );
        throw new Error("aborted");
      })();
    },
    turn: createRecordingTurn(),
  });
  controller.abort();
  await running;
  await life.settled;
  assert.equal(given.abortController.signal.aborted, true);
});
