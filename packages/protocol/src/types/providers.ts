// Agent CLIs on a Host: their models, commands, skills, versions and usage limits.

import type { ModelOption } from "../model-options.js";
import type { AiProvider } from "../provider-capabilities.js";

export interface CliUpdatesResponse {
  checkedAt: string;
  latest: Partial<Record<AiProvider, string | null>>;
}

export type CliUpgradeResponse =
  | { ok: true; output: string }
  | { ok: false; error: string };

export interface UsageLimitWindow {
  label: string;
  resetAfterSeconds?: number | null;
  resetAt?: string | null;
  usedPercent: number;
}

export interface UsageLimitsResponse {
  error?: string | null;
  fetchedAt?: string;
  limits?: UsageLimitWindow[];
  note?: string | null;
  provider?: AiProvider;
  source?: string;
  status?: "ok" | "unavailable";
}

/** What a model fetch answers: each provider it fetched, and when. */
export type ProviderModelsResponse = Partial<
  Record<AiProvider, ProviderModelFetchResult>
> & {
  fetchedAt: string;
};

export interface ProviderModelFetchResult {
  installed: boolean;
  models: ModelOption[];
  source: ModelFetchSource;
  /** Whether the CLI says it can create images; left out when it does not say. */
  images?: boolean;
  error?: string;
  version?: string | null;
}

export type ModelFetchSource = "cli" | "unavailable";

export interface ProviderCommandsResponse {
  commands: AgentCommand[];
  errors: string[];
  provider: AiProvider;
}

/**
 * A command the provider's agent runs itself, sent as a message whose first
 * token is `/name` (packages/host/src/api/commands/index.js). `source` is "builtin"
 * only where the provider marks its own.
 */
export interface AgentCommand {
  aliases: string[];
  argumentHint: string;
  description: string;
  name: string;
  source: "builtin" | "custom";
}

export interface ProviderSkillsResponse {
  errors: string[];
  provider: AiProvider;
  skills: ProviderSkill[];
}

/**
 * An Agent Skill (SKILL.md folder) or legacy command file that the selected
 * provider can invoke. Discovered by the main process the same way each
 * provider CLI discovers it; Dream never loads the skill body itself.
 */
export interface ProviderSkill {
  argumentHint?: string;
  description: string;
  directory: string;
  displayName?: string;
  enabled: boolean;
  kind: "skill" | "command";
  name: string;
  path: string;
  pluginId?: string;
  provider: AiProvider;
  scope: ProviderSkillScope;
  shortDescription?: string;
  /** Where the provider found it: claude, codex, agents, opencode. */
  source: string;
  /**
   * The provider does not load this skill itself (a `.agents/skills` skill
   * listed for Claude Code): a mention points the agent at its SKILL.md.
   */
  readByPath?: true;
  /** `user-invocable: false`: the model may use it, but it is hidden from menus. */
  userInvocable?: false;
  /** `disable-model-invocation`: only runs when the user mentions it. */
  userInvocationOnly?: true;
}

export type ProviderSkillScope =
  | "project"
  | "user"
  | "system"
  | "plugin"
  | "admin";
