// Hub API answers that are not an Operation's output schema alone.

/** A Project as a Host's catalog shares it (no workspace fields). */
export type HubProject = Record<string, unknown> & {
  id: string;
  name: string;
  path: string;
};

/** A Project the Hub API created, or found already at that folder. */
export interface HubProjectCreateResponse {
  created: boolean;
  project: HubProject;
}

/** A worktree the Hub API created, and its Project. */
export interface HubWorktreeCreateResponse {
  project: HubProject;
  worktree: {
    baseRef: string;
    branch: string;
    mainWorktreePath: string;
    path: string;
    repoRoot: string;
  };
}
