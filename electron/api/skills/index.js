/**
 * Provider skill catalog.
 *
 * Dream never injects SKILL.md content into prompts. Skills are discovered
 * so the composer can offer them and so the send-time dispatch can rewrite a
 * `$name` mention into the syntax each agent expands natively.
 */

import path from "node:path";
import { onCodexSkillsChanged } from "../chat/codex-app-server-client.js";
import { discoverAntigravitySkills } from "./antigravity-skills.js";
import {
  getAgentsUserSkillsDirectory,
  syncClaudeSkillLinks,
} from "./claude-links.js";
import { discoverClaudeSkills } from "./claude-skills.js";
import { discoverCodexSkills } from "./codex-skills.js";
import { discoverOpenCodeSkills } from "./opencode-skills.js";
import { setSkillWatchHandler, watchSkillRoots } from "./watch.js";

const CACHE_TTL_MS = 30_000;
const cache = new Map();

const cacheKey = (provider, projectPath) =>
  `${provider}::${projectPath ? projectPath.trim() : ""}`;

// With linking on, links are brought up to date before Claude's skills are
// listed, and `~/.agents/skills` is watched so a new skill there refreshes
// the catalog (and so gets linked) even when every skill in it is linked.
const discoverClaudeSkillsWithLinks = async (options) => {
  if (await syncClaudeSkillLinks()) {
    void watchSkillRoots([getAgentsUserSkillsDirectory()]);
  }
  return discoverClaudeSkills(options);
};

const DISCOVERERS = {
  antigravity: discoverAntigravitySkills,
  anthropic: discoverClaudeSkillsWithLinks,
  openai: discoverCodexSkills,
  opencode: discoverOpenCodeSkills,
};

export const SKILL_PROVIDERS = Object.keys(DISCOVERERS);

export const invalidateSkillCache = (provider) => {
  if (!provider) {
    cache.clear();
    return;
  }
  for (const key of cache.keys()) {
    if (key.startsWith(`${provider}::`)) {
      cache.delete(key);
    }
  }
};

onCodexSkillsChanged(() => invalidateSkillCache("openai"));
setSkillWatchHandler(() => invalidateSkillCache());

// The directory holding each skill folder is a skill root worth watching.
const collectSkillRoots = (skills) => {
  const roots = new Set();
  for (const skill of skills) {
    if (skill.directory && skill.scope !== "system") {
      roots.add(path.dirname(skill.directory));
    }
  }
  return [...roots];
};

/**
 * @returns {Promise<{ provider: string, skills: ProviderSkill[], errors: string[] }>}
 */
export const listProviderSkills = async ({
  force = false,
  mcpServers = [],
  projectPath,
  provider,
}) => {
  const discover = DISCOVERERS[provider];
  if (!discover) {
    return { errors: [], provider, skills: [] };
  }

  const key = cacheKey(provider, projectPath);
  const cached = cache.get(key);
  if (!force && cached?.pending) {
    return cached.pending;
  }
  if (!force && cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return cached.value;
  }

  // A forced read starts fresh after the previous discovery (which may
  // synchronize Claude skill links). Ordinary callers join the latest read.
  const pending = Promise.resolve(cached?.pending)
    .then(() => discover({ mcpServers, projectPath }))
    .then((result) => {
      const value = {
        errors: result.errors ?? [],
        provider,
        skills: (result.skills ?? []).map((skill) => ({ ...skill, provider })),
      };
      if (cache.get(key)?.pending === pending) {
        cache.set(key, { at: Date.now(), value });
        void watchSkillRoots(collectSkillRoots(value.skills));
      }
      return value;
    })
    .catch((error) => {
      if (cache.get(key)?.pending === pending) cache.delete(key);
      return {
        errors: [error instanceof Error ? error.message : String(error)],
        provider,
        skills: [],
      };
    });
  cache.set(key, { at: cached?.at ?? 0, pending, value: cached?.value });
  return pending;
};
