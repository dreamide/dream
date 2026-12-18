import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import { mergeListedSkills } from "../skills/cli-skills.js";
import { listProviderSkills } from "../skills/index.js";
import { readAgentCatalog } from "./catalog.js";
import { readClaudeCatalog } from "./claude-commands.js";
import { readCodexCatalog } from "./codex-commands.js";
import { splitGrokCommands } from "./grok-commands.js";
import { listProviderCommands } from "./index.js";

vi.mock("../skills/index.js", () => ({ listProviderSkills: vi.fn() }));
vi.mock("./catalog.js", async (importOriginal) => ({
  ...(await importOriginal()),
  readAgentCatalog: vi.fn(),
}));
vi.mock("../shared/cli.js", () => ({
  resolveCliCommandPath: async () => "claude",
}));

const command = (name, extra = {}) => ({
  aliases: [],
  argumentHint: "",
  description: "",
  name,
  source: "builtin",
  ...extra,
});

const catalogSkill = (name, extra = {}) => ({
  argumentHint: "",
  description: "",
  name,
  scope: "user",
  ...extra,
});

beforeEach(() => {
  listProviderSkills.mockResolvedValue({ skills: [] });
});

const list = (provider) =>
  listProviderCommands({ projectPath: "/work", provider });

test("commands that change what Dream owns are left out, with their aliases", async () => {
  readAgentCatalog.mockResolvedValue({
    commands: [
      command("model"),
      command("clear", { aliases: ["reset", "new"] }),
      command("Rename"),
      command("doctor", { aliases: ["checkup"] }),
      command("compact"),
      command("goal"),
    ],
    errors: [],
    skills: [],
  });
  const { commands } = await list("anthropic");
  assert.deepEqual(
    commands.map((entry) => entry.name),
    ["compact", "goal"],
  );
});

test("the menu holds commands only; skills the CLI runs as /name are kept for dispatch", async () => {
  readAgentCatalog.mockResolvedValue({
    commands: [command("goal"), command("ask-matt", { source: "custom" })],
    errors: [],
    skills: [catalogSkill("tdd"), catalogSkill("init", { scope: "system" })],
  });
  // A command file is in the Skill catalog too, as a command, and stays.
  listProviderSkills.mockResolvedValue({
    skills: [
      { kind: "command", name: "ask-matt" },
      { kind: "skill", name: "goal" },
    ],
  });
  const { commands, skillCommands } = await list("anthropic");
  assert.deepEqual(
    commands.map((entry) => entry.name),
    ["ask-matt"],
  );
  // `goal` is a skill in the Skill catalog, so it is matched, not offered.
  assert.deepEqual(
    skillCommands.map((entry) => entry.name),
    ["tdd", "init", "goal"],
  );
});

test("Grok's skills are the entries backed by a SKILL.md", () => {
  const { commands, skills } = splitGrokCommands([
    { description: "Set a goal", input: { hint: "<objective>" }, name: "goal" },
    {
      _meta: { workflowPath: "C:\\grok\\deep-research.rhai" },
      description: "Research",
      name: "deep-research",
    },
    {
      _meta: {
        path: "C:\\Users\\me\\.agents\\skills\\tdd\\SKILL.md",
        qualifiedName: "user:tdd",
        scope: "user",
      },
      description: "Test first",
      name: "user:tdd",
    },
    {
      _meta: {
        path: "C:\\plugins\\pocock\\skills\\tdd\\SKILL.md",
        qualifiedName: "mattpocock-skills:tdd",
        scope: "user",
      },
      name: "mattpocock-skills:tdd",
    },
    {
      _meta: { path: "C:\\grok\\bundled\\resume\\SKILL.md", scope: "bundled" },
      name: "resume-codex",
    },
  ]);
  assert.deepEqual(
    commands.map((entry) => [entry.name, entry.argumentHint]),
    [
      ["goal", "<objective>"],
      ["deep-research", ""],
    ],
  );
  assert.deepEqual(
    skills.map((skill) => [skill.name, skill.scope, skill.pluginId ?? null]),
    [
      ["user:tdd", "user", null],
      ["mattpocock-skills:tdd", "plugin", "mattpocock-skills"],
      ["resume-codex", "system", null],
    ],
  );
});

test("Grok's hidden/trashed skills are neither skills nor commands", () => {
  const { commands, skills } = splitGrokCommands([
    {
      _meta: { path: "/root/.claude/skills/.trash/1-a/docs/SKILL.md" },
      name: "docs",
    },
    {
      _meta: { path: "C:\\me\\.claude\\skills\\.trash\\1-a\\pdf\\SKILL.md" },
      name: "pdf",
    },
    {
      _meta: {
        path: "C:\\me\\.claude\\skills\\synced\\acct\\.staging\\32604\\.replaced-32604-abc\\SKILL.md",
      },
      name: "android-widget-builder",
    },
    { _meta: { path: "/root/.claude/skills/tdd/SKILL.md" }, name: "tdd" },
  ]);
  assert.deepEqual(commands, []);
  assert.deepEqual(
    skills.map((skill) => skill.name),
    ["tdd"],
  );
});

test("Claude's commands are what it lists that its skill list does not", async () => {
  const catalog = await readClaudeCatalog({
    projectPath: "/work",
    runQuery: () => ({
      reloadSkills: async () => ({
        skills: [
          { builtin: true, description: "Write CLAUDE.md", name: "init" },
          { description: "Plugin skill", name: "design:critique" },
          { description: "Mine", name: "tdd" },
        ],
      }),
      supportedCommands: async () => [
        { builtin: true, name: "goal" },
        { builtin: true, name: "init" },
        { name: "design:critique" },
        { name: "ask-matt" },
        { name: "tdd" },
      ],
    }),
  });
  assert.deepEqual(
    catalog.commands.map((entry) => [entry.name, entry.source]),
    [
      ["goal", "builtin"],
      ["ask-matt", "custom"],
    ],
  );
  assert.deepEqual(
    catalog.skills.map((skill) => [skill.name, skill.scope]),
    [
      ["init", "system"],
      ["design:critique", "plugin"],
      ["tdd", "user"],
    ],
  );
});

test("a skill found on disk keeps its entry; the rest come from the CLI's list", () => {
  const merged = mergeListedSkills(
    [{ kind: "skill", name: "tdd", path: "/home/.claude/skills/tdd/SKILL.md" }],
    [
      catalogSkill("tdd"),
      catalogSkill("design:critique", { pluginId: "design", scope: "plugin" }),
    ],
    "claude",
  );
  assert.deepEqual(
    merged.map((skill) => [skill.name, skill.path, skill.scope ?? null]),
    [
      ["design:critique", "", "plugin"],
      ["tdd", "/home/.claude/skills/tdd/SKILL.md", null],
    ],
  );
});

test("Codex offers only commands Dream runs through its app server", async () => {
  const { commands, skills } = await readCodexCatalog();
  assert.deepEqual(
    commands.map((entry) => entry.name),
    ["goal", "compact", "review", "status", "mcp", "init"],
  );
  assert.deepEqual(skills, []);
});
