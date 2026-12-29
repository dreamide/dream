import { expect, test, vi } from "vitest";
import { execCliCommand, getCliVersion } from "../shared/cli.js";
import { fetchOpenCodeUsageStats } from "./opencode-usage.js";

vi.mock("../shared/cli.js", () => ({
  execCliCommand: vi.fn(),
  getCliVersion: vi.fn(),
  isCliCommandAvailable: async () => true,
}));
vi.mock("./opencode-auth.js", () => ({
  openCodeAuth: { readGoApiKey: async () => null },
}));
vi.mock("./opencode-server.js", () => ({
  withOpenCodeServer: async () => {
    throw new Error("SDK unavailable");
  },
}));

test("OpenCode 2 reads JSON stats directly without an SDK failure", async () => {
  getCliVersion.mockResolvedValueOnce("opencode v2.6.7");
  execCliCommand.mockResolvedValueOnce({
    stdout: JSON.stringify({
      sessions: 2,
      prompts: 3,
      steps: 8,
      tokens: { input: 10, output: 20, cache: { read: 5 } },
      cost: 0.03,
      models: [
        { model: { providerID: "go", id: "demo" }, steps: 8, cost: 0.03 },
      ],
      tools: { usage: [{ name: "edit", calls: 3 }] },
    }),
  });
  const result = await fetchOpenCodeUsageStats();
  expect(result.error).toBeFalsy();
  expect(execCliCommand).toHaveBeenLastCalledWith(
    "opencode",
    ["stats", "--days", "30", "--models", "--json", "--limit", "10"],
    expect.anything(),
  );
  expect(result.stats).toContainEqual({ label: "Tokens", value: "35" });
  expect(result.modelStats[0].id).toBe("go/demo");
  expect(result.toolStats[0].label).toBe("edit");
});

test("OpenCode 1 keeps the numeric models flag and text report", async () => {
  getCliVersion.mockResolvedValueOnce("1.17.11");
  execCliCommand.mockResolvedValueOnce({
    stdout: "OVERVIEW\nSessions  2",
    stderr: "",
  });
  const result = await fetchOpenCodeUsageStats();
  expect(execCliCommand).toHaveBeenLastCalledWith(
    "opencode",
    ["stats", "--days", "30", "--models", "10"],
    expect.anything(),
  );
  expect(result.stats).toContainEqual({ label: "Sessions", value: "2" });
});
