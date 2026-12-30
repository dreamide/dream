import { expect, test, vi } from "vitest";
import { createCommandOutput } from "./codex-command-output.js";
import { createNotificationHandler } from "./codex-notifications.js";

test("command buffers are bounded, isolated, and consumed even with aggregate output", () => {
  const outputs = createCommandOutput();
  outputs.append({ itemId: "a", delta: "first" });
  outputs.append({ itemId: "b", delta: "other" });
  outputs.append({ itemId: "a", delta: "x".repeat(512 * 1024 + 3) });
  expect(outputs.take({ id: "a" })).toBe("x".repeat(512 * 1024));
  expect(outputs.take({ id: "b", aggregatedOutput: "" })).toBe("");
  expect(outputs.take({ id: "b" })).toBe("");
});

test("only the root completion drains pending tools then closes active children and settles", async () => {
  const events = [];
  const notify = createNotificationHandler({
    root: { threadId: "root" },
    life: { ended: false },
    goals: { turnCompleted: vi.fn(), settle: () => events.push("settled") },
    turn: {
      todosFromTool: () => false,
      metadata: vi.fn(),
      toolStart: () => true,
      toolOutput: (id) => events.push(id),
    },
  });
  notify({
    method: "item/started",
    params: { item: { type: "subAgentActivity", agentThreadId: "child" } },
  });
  notify({
    method: "item/completed",
    params: { item: { type: "fileChange", id: "file", diff: "patch" } },
  });
  const done = (threadId) =>
    notify({
      method: "turn/completed",
      params: { threadId, turn: { id: "turn" } },
    });
  done("child");
  done("root");
  expect(events).toEqual([]);
  await vi.waitFor(() =>
    expect(events).toEqual(["file", "subagent-child", "settled"]),
  );
});

const imageHandler = () => {
  const turn = {
    imageOutput: vi.fn(),
    metadata: vi.fn(),
    todosFromTool: () => false,
    toolError: vi.fn(),
    toolStart: vi.fn(() => true),
  };
  const notify = createNotificationHandler({
    root: { threadId: "root" },
    life: { ended: false },
    goals: {},
    turn,
  });
  return {
    turn,
    item: (method, item) =>
      notify({
        method,
        params: { item: { type: "imageGeneration", id: "i", ...item } },
      }),
  };
};

test("a created image is a tool call that never carries the image's bytes", () => {
  const { item, turn } = imageHandler();
  item("item/started", { result: "", revisedPrompt: null });
  expect(turn.toolStart).toHaveBeenCalledWith(
    expect.objectContaining({ toolCallId: "i", toolName: "generateImage" }),
  );
  item("item/completed", {
    failure: null,
    result: "aGVsbG8=",
    revisedPrompt: "A fox",
    savedPath: "/codex/exec-1.png",
  });
  expect(turn.imageOutput).toHaveBeenCalledWith("i", {
    path: "/codex/exec-1.png",
    prompt: "A fox",
  });
});

test("a failed image says so, with the limit when that is why", () => {
  const { item, turn } = imageHandler();
  item("item/completed", {
    failure: { type: "usageLimitExceeded", limitId: "x", resetsAt: null },
  });
  item("item/completed", { failure: null, savedPath: null });
  expect(turn.toolError.mock.calls).toEqual([
    ["i", "Codex image limit reached."],
    ["i", "Codex could not create the image."],
  ]);
  expect(turn.imageOutput).not.toHaveBeenCalled();
});
