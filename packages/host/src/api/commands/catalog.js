/**
 * The agent catalog: what a provider's CLI lists for a project, read once and
 * shared by the command catalog (`/`, commands/index.js) and the Skill
 * catalog (`$`, skills/index.js).
 *
 * Claude and Grok list their skills and their commands together, and run a
 * skill typed as `/name` as they run a command; the reader for each splits
 * the list, so a skill is offered as a `$` mention and never in the `/` menu.
 * Codex and OpenCode list commands only (Codex's are Dream's own mapping).
 *
 * Reading starts the CLI, so a read is remembered for a while and shared
 * while under way.
 */

import { readClaudeCatalog } from "./claude-commands.js";
import { readCodexCatalog } from "./codex-commands.js";
import { readGrokCatalog } from "./grok-commands.js";
import { readOpenCodeCatalog } from "./opencode-commands.js";

/**
 * A skill as the CLI lists it. `path` is its SKILL.md when the CLI says
 * (Grok); Claude's list carries none.
 * @typedef {{
 *   name: string,
 *   description: string,
 *   argumentHint: string,
 *   path?: string,
 *   pluginId?: string,
 *   scope: import("../../../src/types/ide").ProviderSkillScope,
 * }} CatalogSkill
 */

/**
 * @typedef {{
 *   commands: import("./index.js").AgentCommand[],
 *   skills: CatalogSkill[],
 * }} AgentCatalog
 */

const CACHE_TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 15_000;
const cache = new Map();

const READERS = {
  anthropic: readClaudeCatalog,
  grok: readGrokCatalog,
  openai: readCodexCatalog,
  opencode: readOpenCodeCatalog,
};

export const CATALOG_PROVIDERS = Object.keys(READERS);

const cacheKey = (provider, projectPath) =>
  `${provider}::${projectPath ? projectPath.trim() : ""}`;

export const invalidateAgentCatalog = (provider) => {
  for (const key of [...cache.keys()]) {
    if (!provider || key.startsWith(`${provider}::`)) cache.delete(key);
  }
};

const read = async (provider, projectPath) => {
  const reader = READERS[provider];
  if (!reader) return { commands: [], errors: [], skills: [] };
  try {
    const { commands, skills } = await reader({ projectPath });
    return { commands, errors: [], skills };
  } catch (error) {
    return {
      commands: [],
      errors: [
        error instanceof Error
          ? error.message
          : "Reading the CLI's list failed.",
      ],
      skills: [],
    };
  }
};

/**
 * Never throws: a failed read has empty lists and its reason in `errors`.
 * @returns {Promise<AgentCatalog & { errors: string[] }>}
 */
export const readAgentCatalog = async ({
  force = false,
  projectPath,
  provider,
}) => {
  const key = cacheKey(provider, projectPath);
  const cached = cache.get(key);
  if (cached && !force) {
    const ttl = cached.value?.errors.length ? FAILURE_TTL_MS : CACHE_TTL_MS;
    if (cached.pending || Date.now() - cached.at < ttl) {
      return cached.pending ?? cached.value;
    }
  }
  const pending = read(provider, projectPath);
  cache.set(key, { at: Date.now(), pending, value: null });
  const value = await pending;
  if (cache.get(key)?.pending === pending) {
    cache.set(key, { at: Date.now(), pending: null, value });
  }
  return value;
};
