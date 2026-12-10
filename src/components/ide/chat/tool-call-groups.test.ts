import type { UIMessage } from "ai";
import { describe, expect, test } from "vitest";
import { summarizeToolGroup } from "./tool-call-groups";

const makeToolPart = (
  toolName: string,
  state: string,
  extra: Record<string, unknown> = {},
) =>
  ({
    input: {},
    state,
    toolCallId: `call-${toolName}-${state}`,
    toolName,
    type: "dynamic-tool",
    ...extra,
  }) as unknown as UIMessage["parts"][number];

describe("summarizeToolGroup", () => {
  test("marks a tool kind as running when any tool in the group is still in progress", () => {
    const summaries = summarizeToolGroup([
      { index: 0, part: makeToolPart("run_command", "output-available") },
      { index: 1, part: makeToolPart("run_command", "input-available") },
      { index: 2, part: makeToolPart("read_file", "output-available") },
    ]);

    expect(summaries).toEqual([
      { count: 2, kind: "command", running: true, type: "tool" },
      { count: 1, kind: "read", running: false, type: "tool" },
    ]);
  });

  test("marks a tool kind as not running once all tools of that kind finish", () => {
    const summaries = summarizeToolGroup([
      { index: 0, part: makeToolPart("run_command", "output-available") },
      { index: 1, part: makeToolPart("run_command", "output-available") },
    ]);

    expect(summaries).toEqual([
      { count: 2, kind: "command", running: false, type: "tool" },
    ]);
  });

  test("treats approval-requested and input-streaming tools as running", () => {
    const summaries = summarizeToolGroup([
      { index: 0, part: makeToolPart("run_command", "approval-requested") },
      { index: 1, part: makeToolPart("read_file", "input-streaming") },
    ]);

    expect(summaries).toEqual([
      { count: 1, kind: "command", running: true, type: "tool" },
      { count: 1, kind: "read", running: true, type: "tool" },
    ]);
  });
});
