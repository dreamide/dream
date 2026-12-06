import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import { listProviderCommands, settleCommandList } from "../commands/index.js";
import {
  commandSessionError,
  formatAgentCommand,
  parseAgentCommand,
  planCommandDispatch,
  resolveCommandDispatch,
} from "./command-dispatch.js";

vi.mock("../commands/index.js", async (importOriginal) => ({
  ...(await importOriginal()),
  listProviderCommands: vi.fn(),
}));

const command = (name, extra = {}) => ({
  aliases: [],
  argumentHint: "",
  description: "",
  name,
  source: "builtin",
  ...extra,
});

const COMMANDS = [command("goal"), command("usage", { aliases: ["cost"] })];

const userMessage = (text) => ({
  id: text,
  parts: [{ text, type: "text" }],
  role: "user",
});

beforeEach(() => {
  listProviderCommands.mockReset();
  listProviderCommands.mockResolvedValue({ commands: COMMANDS, errors: [] });
});

test("a command is the first token; the rest of the message is its arguments", () => {
  assert.deepEqual(parseAgentCommand("  /goal  ship it\nthen stop "), {
    arguments: "ship it\nthen stop",
    name: "goal",
  });
  assert.deepEqual(parseAgentCommand("/compact"), {
    arguments: "",
    name: "compact",
  });
  assert.equal(parseAgentCommand("please /goal x"), null);
  assert.equal(parseAgentCommand("/usr/bin/env is missing"), null);
  assert.equal(parseAgentCommand("/ goal"), null);
  assert.equal(
    formatAgentCommand({ arguments: "x y", name: "goal" }),
    "/goal x y",
  );
  assert.equal(formatAgentCommand({ arguments: "", name: "goal" }), "/goal");
});

test("only a name or alias in the catalog is a command, spelt as the catalog spells it", () => {
  const plan = (text, provider = "anthropic") =>
    planCommandDispatch({ commands: COMMANDS, provider, text });
  assert.deepEqual(plan("/GOAL finish"), { arguments: "finish", name: "goal" });
  assert.deepEqual(plan("/cost"), { arguments: "", name: "usage" });
  assert.equal(plan("/etc is read-only"), null);
  // Antigravity runs no Agent commands.
  assert.equal(plan("/goal finish", "antigravity"), null);
});

test("dispatch reads the catalog only for a user message that starts with a slash", async () => {
  assert.equal(
    await resolveCommandDispatch({
      messages: [userMessage("hello")],
      projectPath: "/work",
      provider: "openai",
    }),
    null,
  );
  assert.equal(listProviderCommands.mock.calls.length, 0);

  assert.deepEqual(
    await resolveCommandDispatch({
      messages: [userMessage("/goal ship")],
      projectPath: "/work",
      provider: "openai",
    }),
    { arguments: "ship", name: "goal" },
  );

  // A turn continuing an assistant message is not a new command.
  assert.equal(
    await resolveCommandDispatch({
      messages: [
        userMessage("/goal ship"),
        { id: "a", parts: [], role: "assistant" },
      ],
      projectPath: "/work",
      provider: "openai",
    }),
    null,
  );
});

test("a skill the provider runs as /name is dispatched though the menu leaves it out", async () => {
  listProviderCommands.mockResolvedValue({
    commands: COMMANDS,
    errors: [],
    skillCommands: [command("tdd", { source: "custom" })],
  });
  assert.deepEqual(
    await resolveCommandDispatch({
      messages: [userMessage("/tdd add a parser")],
      projectPath: "/work",
      provider: "grok",
    }),
    { arguments: "add a parser", name: "tdd" },
  );
});

test("a catalog failure sends the message as prose", async () => {
  listProviderCommands.mockRejectedValue(new Error("CLI missing"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  assert.equal(
    await resolveCommandDispatch({
      messages: [userMessage("/goal ship")],
      projectPath: "/work",
      provider: "grok",
    }),
    null,
  );
  warn.mockRestore();
});

test("a command needs the provider's session unless it is the chat's first message", () => {
  assert.equal(
    commandSessionError({ messages: [userMessage("/goal")], resumed: false }),
    null,
  );
  assert.equal(
    commandSessionError({
      messages: [userMessage("a"), userMessage("/goal")],
      resumed: true,
    }),
    null,
  );
  assert.ok(
    commandSessionError({
      messages: [userMessage("a"), userMessage("/goal")],
      resumed: false,
    }),
  );
});

test("the catalog drops skills and repeats, built-ins first in the provider's order", () => {
  const settled = settleCommandList(
    [
      command("review", { source: "custom" }),
      command("goal"),
      command("pdf", { source: "custom" }),
      command("compact"),
      command("Goal", { source: "custom" }),
    ],
    [{ name: "PDF" }],
  );
  assert.deepEqual(
    settled.map((entry) => entry.name),
    ["goal", "compact", "review"],
  );
});
