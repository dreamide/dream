import { expect, test, vi } from "vitest";
import { readOpenCodeCatalog } from "../commands/opencode-commands.js";
import { execCliCommand, getCliVersion } from "../shared/cli.js";
import { discoverOpenCodeSkills } from "../skills/opencode-skills.js";
import { runAgentCli } from "./agent-cli-run.js";
import { runOpenCodePrompt } from "./generate-text.js";
import { fetchOpenCodeModels } from "./provider-models.js";

vi.mock("../shared/cli.js", async (importOriginal) => ({
  ...(await importOriginal()),
  execCliCommand: vi.fn(),
  getCliVersion: vi.fn(async () => "opencode v2.6.7"),
  isCliCommandAvailable: async () => true,
}));
vi.mock("./agent-cli-run.js", async (importOriginal) => ({
  ...(await importOriginal()),
  runAgentCli: vi.fn(),
}));
vi.mock("./model-options.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchOpenCodeContextWindowsFromModelsDev: async () => new Map(),
}));

const model = "opencode-go/kimi-k3.2-flash";
const projectPath = "/my project";

test.each([
  ["opencode v2.6.7", ["models"]],
  ["1.19.6", ["models", "--refresh"]],
])("model refresh uses flags supported by %s", async (version, args) => {
  getCliVersion.mockResolvedValueOnce(version);
  execCliCommand.mockResolvedValueOnce({ stdout: model, stderr: "" });
  const result = await fetchOpenCodeModels({ force: true });
  expect(result.models.map(({ id }) => id)).toEqual([model]);
  expect(execCliCommand).toHaveBeenLastCalledWith(
    "opencode",
    args,
    expect.anything(),
  );
});

test("OpenCode 2 sends one-shot prompts on stdin and returns only text", async () => {
  runAgentCli.mockImplementationOnce(async ({ onEvent }) => {
    onEvent({
      type: "reasoning",
      part: { type: "reasoning", text: "thinking" },
    });
    onEvent({ type: "text", part: { type: "text", text: "A title" } });
  });
  const text = await runOpenCodePrompt({
    model,
    projectPath,
    system: "Title",
    prompt: "Hello",
  });
  expect(text).toBe("A title");
  expect(runAgentCli).toHaveBeenCalledWith(
    expect.objectContaining({
      args: expect.arrayContaining([
        "run",
        "--agent",
        "plan",
        "--model",
        model,
      ]),
      cwd: projectPath,
      stdin: "Title\n\nHello",
    }),
  );
});

test("OpenCode 2 reads commands and skills for the active project", async () => {
  execCliCommand.mockResolvedValueOnce({
    stdout: JSON.stringify({ data: [{ name: "review" }] }),
  });
  const catalog = await readOpenCodeCatalog({ projectPath });
  expect(catalog.commands[0].name).toBe("review");
  expect(execCliCommand).toHaveBeenLastCalledWith(
    "opencode",
    [
      "api",
      "GET",
      "/api/command",
      "-H",
      "x-opencode-directory:%2Fmy%20project",
    ],
    expect.anything(),
  );
  execCliCommand.mockResolvedValueOnce({
    stdout: JSON.stringify({
      data: [
        { name: "builtin", path: "skill://builtin/SKILL.md" },
        { name: "local", path: "/my project/.opencode/skills/local/SKILL.md" },
      ],
    }),
  });
  const { skills } = await discoverOpenCodeSkills({ projectPath });
  expect(skills.find((s) => s.name === "builtin")).toMatchObject({
    scope: "system",
    path: "",
  });
  expect(skills.find((s) => s.name === "local")).toMatchObject({
    scope: "project",
  });
});

test("OpenCode 1 gets project commands from the SDK and skills from debug", async () => {
  getCliVersion.mockResolvedValueOnce("1.19.6").mockResolvedValueOnce("1.19.6");
  const list = vi.fn(async () => ({ data: [{ name: "init" }] }));
  const { commands } = await readOpenCodeCatalog({
    projectPath,
    withServer: (_, read) => read({ command: { list } }),
  });
  expect(commands[0].name).toBe("init");
  expect(list).toHaveBeenCalledWith({ query: { directory: projectPath } });
  execCliCommand.mockResolvedValueOnce({
    stdout: JSON.stringify([
      {
        name: "local",
        location: `${projectPath}/.opencode/skills/local/SKILL.md`,
      },
    ]),
  });
  const { skills } = await discoverOpenCodeSkills({ projectPath });
  expect(skills[0].name).toBe("local");
  expect(execCliCommand).toHaveBeenLastCalledWith(
    "opencode",
    ["debug", "skill"],
    expect.objectContaining({ cwd: projectPath }),
  );
});
