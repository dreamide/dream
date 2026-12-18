import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "vitest";
import { discoverAntigravitySkills } from "./antigravity-skills.js";
import {
  applyClaudeSkillOverride,
  discoverClaudePluginSkills,
  discoverClaudeSkills,
} from "./claude-skills.js";
import {
  parseCodexSkillsListResponse,
  scanCodexSkillDirectories,
} from "./codex-skills.js";
import { parseOpenCodeDebugSkills } from "./opencode-skills.js";
import {
  collectProjectAncestors,
  dedupeSkillsByName,
  isHiddenSkillPath,
  scanCommandRoot,
  scanSkillRoot,
} from "./scan.js";

let tempRoot;
let home;
let project;
const previousEnv = {};

const writeSkill = async (root, name, frontMatter = {}, body = "Body") => {
  const directory = path.join(root, name);
  await fs.mkdir(directory, { recursive: true });
  const lines = ["---", `name: ${frontMatter.name ?? name}`];
  for (const [key, value] of Object.entries(frontMatter)) {
    if (key !== "name") {
      lines.push(`${key}: ${value}`);
    }
  }
  lines.push("---", body);
  await fs.writeFile(path.join(directory, "SKILL.md"), lines.join("\n"));
  return directory;
};

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "dream-skills-"));
  home = path.join(tempRoot, "home");
  project = path.join(tempRoot, "repo", "packages", "app");
  await fs.mkdir(home, { recursive: true });
  await fs.mkdir(path.join(tempRoot, "repo", ".git"), { recursive: true });
  await fs.mkdir(project, { recursive: true });
  for (const key of [
    "DREAM_SKILLS_HOME",
    "CLAUDE_CONFIG_DIR",
    "ANTIGRAVITY_CONFIG_DIR",
    "ANTIGRAVITY_CLI_DIR",
    "GEMINI_CONFIG_DIR",
    "GEMINI_CLI_DIR",
  ]) {
    previousEnv[key] = process.env[key];
  }
  process.env.DREAM_SKILLS_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = "";
  process.env.ANTIGRAVITY_CONFIG_DIR = "";
  process.env.ANTIGRAVITY_CLI_DIR = "";
  process.env.GEMINI_CONFIG_DIR = "";
  process.env.GEMINI_CLI_DIR = "";
});

afterEach(async () => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  await fs.rm(tempRoot, { force: true, recursive: true });
});

test("collectProjectAncestors walks up to the repository root", async () => {
  const ancestors = await collectProjectAncestors(project);
  assert.deepEqual(ancestors, [
    project,
    path.join(tempRoot, "repo", "packages"),
    path.join(tempRoot, "repo"),
  ]);
});

test("scanSkillRoot reads SKILL.md folders, including synced layouts, and skips trash", async () => {
  const root = path.join(home, ".claude", "skills");
  await writeSkill(root, "deploy", {
    description: "Deploy the app",
    "disable-model-invocation": "true",
  });
  await writeSkill(path.join(root, "synced", "account-1"), "pdf", {
    description: "Work with PDFs",
  });
  await writeSkill(path.join(root, ".trash", "x"), "old", {
    description: "Deleted",
  });
  await fs.mkdir(path.join(root, "deploy", "scripts"), { recursive: true });

  const skills = await scanSkillRoot({
    directory: root,
    scope: "user",
    source: "claude",
  });
  assert.deepEqual(skills.map((skill) => skill.name).sort(), ["deploy", "pdf"]);
  const deploy = skills.find((skill) => skill.name === "deploy");
  assert.equal(deploy.description, "Deploy the app");
  assert.equal(deploy.userInvocationOnly, true);
  assert.equal(deploy.scope, "user");
  assert.equal(deploy.kind, "skill");
  assert.equal(deploy.path, path.join(root, "deploy", "SKILL.md"));
});

test("scanSkillRoot returns nothing for a missing directory", async () => {
  assert.deepEqual(
    await scanSkillRoot({
      directory: path.join(home, "missing"),
      scope: "user",
      source: "claude",
    }),
    [],
  );
});

test("scanCommandRoot reads command files and uses the body as description", async () => {
  const root = path.join(home, ".claude", "commands");
  await fs.mkdir(path.join(root, "frontend"), { recursive: true });
  await fs.writeFile(
    path.join(root, "review.md"),
    "---\ndescription: Review a PR\nargument-hint: <pr-number>\n---\nReview $ARGUMENTS",
  );
  await fs.writeFile(
    path.join(root, "frontend", "component.md"),
    "# Create a component\n\nScaffold it.",
  );

  const commands = await scanCommandRoot({
    directory: root,
    scope: "user",
    source: "claude",
  });
  const byName = Object.fromEntries(commands.map((c) => [c.name, c]));
  assert.equal(byName.review.description, "Review a PR");
  assert.equal(byName.review.argumentHint, "<pr-number>");
  assert.equal(byName.review.kind, "command");
  assert.equal(byName.component.description, "Create a component");
});

test("discoverClaudeSkills merges user and project roots with user precedence and overrides", async () => {
  await writeSkill(path.join(home, ".claude", "skills"), "deploy", {
    description: "User deploy",
  });
  await writeSkill(path.join(tempRoot, "repo", ".claude", "skills"), "deploy", {
    description: "Project deploy",
  });
  await writeSkill(path.join(tempRoot, "repo", ".claude", "skills"), "test", {
    description: "Run tests",
  });
  await writeSkill(path.join(project, ".claude", "skills"), "nested", {
    description: "Nested skill",
  });
  // Shared locations Claude Code does not read: listed, but read on mention.
  await writeSkill(
    path.join(tempRoot, "repo", ".agents", "skills"),
    "shared-project",
    {
      description: "Project .agents skill",
    },
  );
  await writeSkill(path.join(home, ".agents", "skills"), "shared-user", {
    description: "User .agents skill",
  });
  await writeSkill(path.join(home, ".agents", "skills"), "deploy", {
    description: "Shadowed by Claude's own",
  });
  await fs.mkdir(path.join(tempRoot, "repo", ".claude"), { recursive: true });
  await fs.writeFile(
    path.join(tempRoot, "repo", ".claude", "settings.json"),
    JSON.stringify({
      skillOverrides: { test: "off", nested: "user-invocable-only" },
    }),
  );

  const { skills } = await discoverClaudeSkills({ projectPath: project });
  const byName = Object.fromEntries(skills.map((s) => [s.name, s]));
  assert.deepEqual(Object.keys(byName).sort(), [
    "deploy",
    "nested",
    "shared-project",
    "shared-user",
    "test",
  ]);
  assert.equal(byName.deploy.description, "User deploy");
  assert.equal(byName.deploy.scope, "user");
  assert.equal(byName.deploy.readByPath, undefined);
  assert.equal(byName["shared-user"].readByPath, true);
  assert.equal(byName["shared-user"].scope, "user");
  assert.equal(byName["shared-user"].source, "agents");
  assert.equal(byName["shared-project"].readByPath, true);
  assert.equal(byName["shared-project"].scope, "project");
  assert.equal(byName.test.enabled, false);
  assert.equal(byName.nested.userInvocationOnly, true);
  assert.equal(byName.nested.scope, "project");
});

test("applyClaudeSkillOverride leaves unknown values alone", () => {
  const skill = { enabled: true, name: "x" };
  assert.equal(applyClaudeSkillOverride(skill, undefined), skill);
  assert.equal(applyClaudeSkillOverride(skill, "on"), skill);
});

test("parseCodexSkillsListResponse picks the matching cwd entry", () => {
  const result = parseCodexSkillsListResponse(
    {
      data: [
        {
          cwd: "/other",
          errors: [],
          skills: [
            {
              name: "other",
              path: "/other/.agents/skills/other/SKILL.md",
              scope: "repo",
              enabled: true,
            },
          ],
        },
        {
          cwd: project,
          errors: [{ message: "bad SKILL.md at /x" }],
          skills: [
            {
              description: "Create skills",
              enabled: true,
              name: "skill-creator",
              path: "/sys/skill-creator/SKILL.md",
              scope: "system",
            },
            {
              enabled: false,
              interface: { displayName: "Release Helper" },
              name: "release",
              path: `${project}/.agents/skills/release/SKILL.md`,
              scope: "repo",
              shortDescription: "Cut a release",
            },
            {
              enabled: true,
              name: "plug",
              path: "/plugins/plug/SKILL.md",
              pluginId: "acme.plug",
              scope: "user",
            },
          ],
        },
      ],
    },
    project,
  );
  assert.deepEqual(result.errors, ["bad SKILL.md at /x"]);
  const byName = Object.fromEntries(result.skills.map((s) => [s.name, s]));
  assert.deepEqual(Object.keys(byName).sort(), [
    "plug",
    "release",
    "skill-creator",
  ]);
  assert.equal(byName["skill-creator"].scope, "system");
  assert.equal(byName.release.enabled, false);
  assert.equal(byName.release.displayName, "Release Helper");
  assert.equal(byName.release.description, "Cut a release");
  assert.equal(byName.release.scope, "project");
  assert.equal(byName.plug.scope, "plugin");
});

test("scanCodexSkillDirectories reads .agents/skills up the tree plus user roots", async () => {
  await writeSkill(path.join(project, ".agents", "skills"), "local", {
    description: "Local",
  });
  await writeSkill(path.join(tempRoot, "repo", ".agents", "skills"), "root", {
    description: "Root",
  });
  await writeSkill(path.join(home, ".agents", "skills"), "user", {
    description: "User",
  });
  await writeSkill(path.join(home, ".codex", "skills"), "legacy", {
    description: "Legacy",
  });
  const { skills } = await scanCodexSkillDirectories({ projectPath: project });
  assert.deepEqual(
    skills.map((s) => `${s.name}:${s.scope}:${s.source}`),
    [
      "legacy:user:codex",
      "local:project:agents",
      "root:project:agents",
      "user:user:agents",
    ],
  );
});

test("parseOpenCodeDebugSkills classifies built-ins, user and project skills", () => {
  const skills = parseOpenCodeDebugSkills(
    `some log line\n${JSON.stringify([
      {
        name: "customize-opencode",
        description: "Built in",
        location: "<built-in>",
        content: "",
      },
      {
        name: "astro",
        description: "Astro",
        location: path.join(home, ".agents", "skills", "astro", "SKILL.md"),
        content: "",
      },
      {
        name: "local",
        description: "Local",
        location: path.join(
          project,
          ".opencode",
          "skills",
          "local",
          "SKILL.md",
        ),
        content: "",
      },
    ])}`,
    { home, projectPath: project },
  );
  const byName = Object.fromEntries(skills.map((s) => [s.name, s]));
  assert.equal(byName["customize-opencode"].scope, "system");
  assert.equal(byName["customize-opencode"].path, "");
  assert.equal(byName.astro.scope, "user");
  assert.equal(byName.astro.source, "agents");
  assert.equal(byName.local.scope, "project");
  assert.equal(byName.local.source, "opencode");
});

test("parseOpenCodeDebugSkills skips trashed and staged copies, keeping live ones", () => {
  const live = "/root/.claude/skills/docs/SKILL.md";
  const syncedLive = "/root/.claude/skills/synced/account-1/pdf/SKILL.md";
  const skills = parseOpenCodeDebugSkills(
    JSON.stringify([
      {
        location: "/root/.claude/skills/.trash/1-a/docs/SKILL.md",
        name: "docs",
      },
      { location: live, name: "docs" },
      { location: "/root/.claude/skills/.trash/1-a/old/SKILL.md", name: "old" },
      {
        location:
          "C:\\Users\\mike\\.claude\\skills\\synced\\acct\\.staging\\32604\\.replaced-32604-abc\\SKILL.md",
        name: "android-widget-builder",
      },
      {
        location: "/root/.claude/skills/.replaced-123/stale/SKILL.md",
        name: "stale",
      },
      { location: syncedLive, name: "pdf" },
    ]),
    { home: "/root" },
  );
  assert.deepEqual(
    skills.map((skill) => [skill.name, skill.path]),
    [
      ["docs", live],
      ["pdf", syncedLive],
    ],
  );
});

test("isHiddenSkillPath flags hidden directories under a skills root without rejecting dot-parents", () => {
  assert.equal(
    isHiddenSkillPath("/root/.claude/skills/.trash/1-a/docs/SKILL.md"),
    true,
  );
  assert.equal(
    isHiddenSkillPath(
      "C:\\Users\\me\\.claude\\skills\\synced\\acct\\.staging\\32604\\.replaced-32604-abc\\SKILL.md",
    ),
    true,
  );
  assert.equal(
    isHiddenSkillPath("/root/.claude/skills/.replaced-123/SKILL.md"),
    true,
  );
  assert.equal(
    isHiddenSkillPath("/root/.claude/skills/.trash/1-a/skills/SKILL.md"),
    true,
  );
  assert.equal(isHiddenSkillPath("/root/.claude/skills/tdd/SKILL.md"), false);
  assert.equal(
    isHiddenSkillPath("/home/user/skills/.claude/skills/tdd/SKILL.md"),
    false,
  );
  assert.equal(
    isHiddenSkillPath("/root/.claude/skills/skills/SKILL.md"),
    false,
  );
  assert.equal(
    isHiddenSkillPath("/root/.claude/skills/next.js/SKILL.md"),
    false,
  );
  assert.equal(isHiddenSkillPath("C:\\grok\\bundled\\resume\\SKILL.md"), false);
  assert.equal(isHiddenSkillPath("<built-in>"), false);
  assert.equal(isHiddenSkillPath(""), false);
});

test("dedupeSkillsByName keeps the first occurrence case-insensitively", () => {
  const result = dedupeSkillsByName([
    { name: "Deploy", scope: "user" },
    { name: "deploy", scope: "project" },
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].scope, "user");
});

test("discoverAntigravitySkills discovers project skills in .gemini/skills and .agents/skills up ancestor tree", async () => {
  const projectGemini = path.join(project, ".gemini", "skills");
  const repoAgents = path.join(tempRoot, "repo", ".agents", "skills");
  await writeSkill(projectGemini, "project-gemini-skill", {
    description: "Project Gemini",
  });
  await writeSkill(repoAgents, "repo-agents-skill", {
    description: "Repo Agents",
  });

  const result = await discoverAntigravitySkills({ projectPath: project });
  assert.equal(result.errors.length, 0);
  const geminiSkill = result.skills.find(
    (s) => s.name === "project-gemini-skill",
  );
  assert.ok(geminiSkill);
  assert.equal(geminiSkill.scope, "project");
  assert.equal(geminiSkill.source, "gemini");

  const agentsSkill = result.skills.find((s) => s.name === "repo-agents-skill");
  assert.ok(agentsSkill);
  assert.equal(agentsSkill.scope, "project");
  assert.equal(agentsSkill.source, "agents");
});

test("discoverAntigravitySkills discovers user skills across config, cli, and agents roots", async () => {
  const configSkills = path.join(home, ".gemini", "config", "skills");
  const cliSkills = path.join(home, ".gemini", "antigravity-cli", "skills");
  const geminiUserSkills = path.join(home, ".gemini", "skills");
  const agentsSkills = path.join(home, ".agents", "skills");
  await writeSkill(configSkills, "user-config-skill", {
    description: "User config",
  });
  await writeSkill(cliSkills, "user-cli-skill", {
    description: "User CLI",
  });
  await writeSkill(geminiUserSkills, "user-gemini-skill", {
    description: "User Gemini",
  });
  await writeSkill(agentsSkills, "user-agents-skill", {
    description: "User agents",
  });

  const result = await discoverAntigravitySkills();
  assert.equal(result.errors.length, 0);

  const configSkill = result.skills.find((s) => s.name === "user-config-skill");
  assert.ok(configSkill);
  assert.equal(configSkill.scope, "user");
  assert.equal(configSkill.source, "gemini");

  const cliSkill = result.skills.find((s) => s.name === "user-cli-skill");
  assert.ok(cliSkill);
  assert.equal(cliSkill.scope, "user");
  assert.equal(cliSkill.source, "gemini");

  const geminiSkill = result.skills.find((s) => s.name === "user-gemini-skill");
  assert.ok(geminiSkill);
  assert.equal(geminiSkill.scope, "user");
  assert.equal(geminiSkill.source, "gemini");

  const agentsSkill = result.skills.find((s) => s.name === "user-agents-skill");
  assert.ok(agentsSkill);
  assert.equal(agentsSkill.scope, "user");
  assert.equal(agentsSkill.source, "agents");
});

test("discoverAntigravitySkills discovers plugin skills with pluginId and respects disabled state", async () => {
  const pluginsDir = path.join(home, ".gemini", "config", "plugins");
  const activePluginDir = path.join(pluginsDir, "active-plugin");
  const disabledPluginDir = path.join(pluginsDir, "disabled-plugin");

  await writeSkill(path.join(activePluginDir, "skills"), "plugin-skill-1", {
    description: "Active",
  });
  await fs.writeFile(
    path.join(activePluginDir, "plugin.json"),
    JSON.stringify({ name: "active-plugin" }),
  );

  await writeSkill(path.join(disabledPluginDir, "skills"), "plugin-skill-2", {
    description: "Disabled",
  });
  await fs.writeFile(
    path.join(disabledPluginDir, "plugin.json"),
    JSON.stringify({ disabled: true, name: "disabled-plugin" }),
  );

  const result = await discoverAntigravitySkills();
  assert.equal(result.errors.length, 0);

  const skill1 = result.skills.find(
    (s) => s.name === "active-plugin:plugin-skill-1",
  );
  assert.ok(skill1);
  assert.equal(skill1.scope, "plugin");
  assert.equal(skill1.pluginId, "active-plugin");
  assert.equal(skill1.enabled, true);

  const skill2 = result.skills.find(
    (s) => s.name === "disabled-plugin:plugin-skill-2",
  );
  assert.ok(skill2);
  assert.equal(skill2.scope, "plugin");
  assert.equal(skill2.pluginId, "disabled-plugin");
  assert.equal(skill2.enabled, false);
});

test("discoverAntigravitySkills discovers system skills from builtin directory", async () => {
  const builtinSkills = path.join(
    home,
    ".gemini",
    "antigravity-cli",
    "builtin",
    "skills",
  );
  await writeSkill(builtinSkills, "system-skill", {
    description: "Builtin system skill",
  });

  const result = await discoverAntigravitySkills();
  assert.equal(result.errors.length, 0);

  const skill = result.skills.find((s) => s.name === "system-skill");
  assert.ok(skill);
  assert.equal(skill.scope, "system");
  assert.equal(skill.source, "gemini");
});

test("discoverAntigravitySkills ranks the workspace above ~/.gemini/config and built-in skills", async () => {
  const projectSkills = path.join(project, ".gemini", "skills");
  const userSkills = path.join(home, ".gemini", "config", "skills");
  const pluginSkills = path.join(
    home,
    ".gemini",
    "config",
    "plugins",
    "some-plugin",
    "skills",
  );
  const systemSkills = path.join(
    home,
    ".gemini",
    "antigravity-cli",
    "builtin",
    "skills",
  );

  await writeSkill(projectSkills, "shared-skill", {
    description: "Project version",
  });
  await writeSkill(userSkills, "shared-skill", {
    description: "User version",
  });
  await writeSkill(pluginSkills, "shared-skill", {
    description: "Plugin version",
  });
  await writeSkill(systemSkills, "shared-skill", {
    description: "System version",
  });

  const resultProject = await discoverAntigravitySkills({
    projectPath: project,
  });
  const foundProject = resultProject.skills.find(
    (s) => s.name === "shared-skill",
  );
  assert.ok(foundProject);
  assert.equal(foundProject.scope, "project");
  assert.equal(foundProject.description, "Project version");

  const resultUser = await discoverAntigravitySkills();
  const foundUser = resultUser.skills.find((s) => s.name === "shared-skill");
  assert.ok(foundUser);
  assert.equal(foundUser.scope, "user");
  assert.equal(foundUser.description, "User version");
});

test("discoverAntigravitySkills lets the CLI's own user roots outrank the workspace", async () => {
  const projectSkills = path.join(project, ".gemini", "skills");
  const cliUserSkills = path.join(home, ".gemini", "skills");
  await writeSkill(projectSkills, "shared-skill", {
    description: "Project version",
  });
  await writeSkill(cliUserSkills, "shared-skill", {
    description: "CLI user version",
  });

  const result = await discoverAntigravitySkills({ projectPath: project });
  const found = result.skills.filter((s) => s.name === "shared-skill");
  assert.equal(found.length, 1);
  assert.equal(found[0].scope, "user");
  assert.equal(found[0].description, "CLI user version");
});

test("discoverAntigravitySkills scans one level deep like the CLI", async () => {
  const projectSkills = path.join(project, ".agents", "skills");
  await writeSkill(projectSkills, "top-level-skill");
  await writeSkill(path.join(projectSkills, "database"), "nested-skill");

  const result = await discoverAntigravitySkills({ projectPath: project });
  const names = result.skills.map((s) => s.name);
  assert.ok(names.includes("top-level-skill"));
  assert.ok(!names.includes("nested-skill"));
});

test("discoverAntigravitySkills reports a malformed config.json instead of ignoring it", async () => {
  const configDir = path.join(home, ".gemini", "config");
  await writeSkill(
    path.join(configDir, "plugins", "some-plugin", "skills"),
    "plugin-skill",
  );
  await fs.writeFile(path.join(configDir, "config.json"), "{ not json");

  const result = await discoverAntigravitySkills();
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /config\.json/);
  assert.ok(result.skills.some((s) => s.name === "some-plugin:plugin-skill"));
});
test("discoverAntigravitySkills discovers skills from workspace directory aliases (.agent, _agents, _agent)", async () => {
  const agentDir = path.join(project, ".agent", "skills");
  const underAgentsDir = path.join(tempRoot, "repo", "_agents", "skills");
  const underAgentDir = path.join(project, "_agent", "skills");

  await writeSkill(agentDir, "agent-alias", { description: ".agent" });
  await writeSkill(underAgentsDir, "under-agents-alias", {
    description: "_agents",
  });
  await writeSkill(underAgentDir, "under-agent-alias", {
    description: "_agent",
  });

  const result = await discoverAntigravitySkills({ projectPath: project });
  assert.equal(result.errors.length, 0);

  const found1 = result.skills.find((s) => s.name === "agent-alias");
  assert.ok(found1);
  assert.equal(found1.scope, "project");
  assert.equal(found1.source, "agents");

  const found2 = result.skills.find((s) => s.name === "under-agents-alias");
  assert.ok(found2);
  assert.equal(found2.scope, "project");
  assert.equal(found2.source, "agents");

  const found3 = result.skills.find((s) => s.name === "under-agent-alias");
  assert.ok(found3);
  assert.equal(found3.scope, "project");
  assert.equal(found3.source, "agents");
});

test("discoverAntigravitySkills respects .antigravity-plugin manifest precedence and config.json plugin overrides", async () => {
  const pluginsDir = path.join(home, ".gemini", "config", "plugins");
  const altManifestPluginDir = path.join(pluginsDir, "alt-manifest");
  const configOverridePluginDir = path.join(pluginsDir, "override-plugin");

  // Plugin with root plugin.json (enabled) but .antigravity-plugin/plugin.json (disabled)
  await writeSkill(
    path.join(altManifestPluginDir, "skills"),
    "alt-manifest-skill",
    { description: "Alt" },
  );
  await fs.writeFile(
    path.join(altManifestPluginDir, "plugin.json"),
    JSON.stringify({ disabled: false, name: "alt-manifest" }),
  );
  await fs.mkdir(path.join(altManifestPluginDir, ".antigravity-plugin"), {
    recursive: true,
  });
  await fs.writeFile(
    path.join(altManifestPluginDir, ".antigravity-plugin", "plugin.json"),
    JSON.stringify({ disabled: true, name: "alt-manifest" }),
  );

  // Plugin whose manifest is disabled, but config.json enables it
  await writeSkill(
    path.join(configOverridePluginDir, "skills"),
    "override-skill",
    { description: "Override" },
  );
  await fs.writeFile(
    path.join(configOverridePluginDir, "plugin.json"),
    JSON.stringify({ disabled: true, name: "override-plugin" }),
  );

  // Write config.json
  const configDir = path.join(home, ".gemini", "config");
  await fs.writeFile(
    path.join(configDir, "config.json"),
    JSON.stringify({
      plugins: {
        "override-plugin": { enabled: true },
      },
    }),
  );

  const result = await discoverAntigravitySkills();
  assert.equal(result.errors.length, 0);

  const altSkill = result.skills.find(
    (s) => s.name === "alt-manifest:alt-manifest-skill",
  );
  assert.ok(altSkill);
  // Disabled by .antigravity-plugin/plugin.json overriding root plugin.json
  assert.equal(altSkill.enabled, false);

  const overrideSkill = result.skills.find(
    (s) => s.name === "override-plugin:override-skill",
  );
  assert.ok(overrideSkill);
  // Enabled by config.json overriding plugin manifest
  assert.equal(overrideSkill.enabled, true);
});

test("discoverAntigravitySkills preserves plugin skills distinct by pluginId without colliding with project skills", async () => {
  const projectSkills = path.join(project, ".gemini", "skills");
  const pluginsDir = path.join(home, ".gemini", "config", "plugins");
  const pluginADir = path.join(pluginsDir, "plugin-a");
  const pluginBDir = path.join(pluginsDir, "plugin-b");

  await writeSkill(projectSkills, "deploy", {
    description: "Project deploy",
  });
  await writeSkill(path.join(pluginADir, "skills"), "deploy", {
    description: "Plugin A deploy",
  });
  await writeSkill(path.join(pluginBDir, "skills"), "deploy", {
    description: "Plugin B deploy",
  });

  const result = await discoverAntigravitySkills({ projectPath: project });
  assert.equal(result.errors.length, 0);

  const projectDeploy = result.skills.find((s) => s.name === "deploy");
  assert.ok(projectDeploy);
  assert.equal(projectDeploy.scope, "project");
  assert.equal(projectDeploy.description, "Project deploy");

  const pluginADeploy = result.skills.find((s) => s.name === "plugin-a:deploy");
  assert.ok(pluginADeploy);
  assert.equal(pluginADeploy.pluginId, "plugin-a");
  assert.equal(pluginADeploy.description, "Plugin A deploy");

  const pluginBDeploy = result.skills.find((s) => s.name === "plugin-b:deploy");
  assert.ok(pluginBDeploy);
  assert.equal(pluginBDeploy.pluginId, "plugin-b");
  assert.equal(pluginBDeploy.description, "Plugin B deploy");
});

test("Claude plugin skills come from each install's manifest, named plugin:skill", async () => {
  const config = path.join(home, ".claude");
  const cache = path.join(config, "plugins", "cache", "market");
  const listed = path.join(cache, "pocock", "1.0.0");
  const unlisted = path.join(cache, "designer", "2.0.0");
  const elsewhere = path.join(cache, "other-project", "1.0.0");
  await writeSkill(path.join(listed, "skills", "engineering"), "tdd");
  await writeSkill(path.join(listed, "skills", "engineering"), "ask-matt", {
    "disable-model-invocation": "true",
  });
  await writeSkill(path.join(listed, "skills", "in-progress"), "draft");
  await fs.mkdir(path.join(listed, ".claude-plugin"), { recursive: true });
  await fs.writeFile(
    path.join(listed, ".claude-plugin", "plugin.json"),
    JSON.stringify({
      name: "pocock",
      skills: ["./skills/engineering/tdd", "./skills/engineering/ask-matt"],
    }),
  );
  await writeSkill(path.join(unlisted, "skills"), "critique");
  await writeSkill(path.join(elsewhere, "skills"), "hidden");
  await fs.writeFile(
    path.join(config, "plugins", "installed_plugins.json"),
    JSON.stringify({
      plugins: {
        "designer@market": [{ installPath: unlisted, scope: "user" }],
        "other-project@market": [
          {
            installPath: elsewhere,
            projectPath: path.join(tempRoot, "elsewhere"),
            scope: "project",
          },
        ],
        "pocock@market": [{ installPath: listed, scope: "user" }],
      },
    }),
  );
  process.env.CLAUDE_CONFIG_DIR = config;

  const skills = await discoverClaudePluginSkills({ projectPath: project });
  assert.deepEqual(
    skills
      .map((skill) => [
        skill.name,
        skill.scope,
        skill.pluginId,
        Boolean(skill.userInvocationOnly),
      ])
      .sort(),
    [
      ["designer:critique", "plugin", "designer", false],
      ["pocock:ask-matt", "plugin", "pocock", true],
      ["pocock:tdd", "plugin", "pocock", false],
    ],
  );
});
