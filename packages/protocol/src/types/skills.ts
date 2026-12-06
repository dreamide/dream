// Skills a Host's agents can use.

export interface SkillFileContents {
  attributes: Record<string, unknown>;
  body: string;
  path: string;
  text: string;
}

export interface CreateSkillResponse {
  paths: string[];
}

/** Links from `~/.claude/skills` to personal `~/.agents/skills` skills. */
export interface ClaudeSkillLinkStatus {
  agentsDirectory: string;
  /** Already reachable from `~/.claude/skills` through the user's own link. */
  alreadyAvailable: string[];
  claudeDirectory: string;
  /** Skipped: `~/.claude/skills` already has something with this name. */
  conflicts: { name: string; path: string }[];
  enabled: boolean;
  errors: string[];
  /** Links this host created and manages. */
  linked: string[];
  /** Would be linked when linking is turned on. */
  pending: string[];
}
