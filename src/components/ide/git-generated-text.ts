/**
 * Git text a model writes for the user: commit messages and pull request
 * details. A fresh status read always consults the host, which verifies
 * the diff before reusing a subject. Within one immutable status snapshot
 * the renderer shares answers by selection, settings and destination.
 *
 * A request already under way is shared, so the commit message warmed when a
 * turn ends is the one the Changes tab then shows. Only answers with text
 * are kept; a failure reaches the caller and is never cached.
 */

import {
  gitChangesKey,
  selectCommitChanges,
} from "@dream/protocol/git-changes.js";
import { apiClient } from "@/lib/api-client";
import type {
  AiProvider,
  ModelSpeed,
  ProjectGitCreatePrNextStep,
  ProjectGitPullRequestDetailsResponse,
  ProjectGitStatusEntry,
  ReasoningEffort,
} from "@/types/ide";
import { projectResourceKey, readProjectResource } from "./project-resources";
import {
  clearRecentCommitMessages,
  trackCommitMessage,
} from "./recent-commit-messages";

export { selectCommitChanges };

/** The model a text is generated with. */
export interface GitGenerationSettings {
  model: string;
  modelSpeed: ModelSpeed;
  provider: AiProvider;
  reasoningEffort: ReasoningEffort | null;
}

export interface CommitMessageRequest extends GitGenerationSettings {
  branch?: string | null;
  /** Identity of the original status list before selection. */
  snapshot: readonly ProjectGitStatusEntry[];
  /** The changes the commit takes (see `selectCommitChanges`). */
  changes: readonly ProjectGitStatusEntry[];
  includeUnstaged: boolean;

  projectPath: string;
}

export interface PullRequestDetailsRequest extends CommitMessageRequest {
  baseBranch: string;
  branch: string | null;
  nextStep: ProjectGitCreatePrNextStep;
  /** The project's git version (refresh key). */
  version: number;
}

const snapshots = new WeakMap<readonly ProjectGitStatusEntry[], number>();
let sequence = 0;
function snapshotId(snapshot: CommitMessageRequest["snapshot"]) {
  let id = snapshots.get(snapshot);
  if (id === undefined) {
    id = ++sequence;
    snapshots.set(snapshot, id);
  }
  return id;
}

const MAX_ENTRIES = 50;
const answers = new Map<string, unknown>();
const pending = new Map<string, Promise<unknown>>();

const remember = (key: string, value: unknown) => {
  answers.delete(key);
  answers.set(key, value);
  if (answers.size > MAX_ENTRIES) {
    const oldest = answers.keys().next().value;
    if (oldest !== undefined) answers.delete(oldest);
  }
};

/** The answer for `key`: kept, shared while under way, or loaded. */
const generate = <T>(
  key: string,
  load: () => Promise<T>,
  keep: (answer: T) => boolean,
): Promise<T> => {
  if (answers.has(key)) {
    return Promise.resolve(answers.get(key) as T);
  }
  const existing = pending.get(key);
  if (existing) {
    return existing as Promise<T>;
  }
  const request = load();
  pending.set(key, request);
  request.then(
    (answer) => {
      if (keep(answer)) remember(key, answer);
    },
    () => undefined,
  );
  void request
    .finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    })
    .catch(() => undefined);
  return request;
};

const commitMessageKey = ({
  snapshot,
  changes,

  includeUnstaged,
  model,
  modelSpeed,
  projectPath,
  provider,
  reasoningEffort,
}: CommitMessageRequest) =>
  `commit\0${gitChangesKey(changes, {
    snapshot: snapshotId(snapshot),
    includeUnstaged,

    model,
    modelSpeed,
    projectPath,
    provider,
    reasoningEffort,
  })}`;

const pullRequestDetailsKey = (request: PullRequestDetailsRequest) =>
  `pull-request\0${gitChangesKey(request.changes, {
    snapshot: snapshotId(request.snapshot),
    baseBranch: request.baseBranch,
    branch: request.branch,
    includeUnstaged: request.includeUnstaged,

    model: request.model,
    modelSpeed: request.modelSpeed,
    nextStep: request.nextStep,
    projectPath: request.projectPath,
    provider: request.provider,
    reasoningEffort: request.reasoningEffort,
    version: request.version,
  })}`;

/** A commit message already generated for these changes, if any. */
export const cachedCommitMessage = (request: CommitMessageRequest) =>
  answers.get(commitMessageKey(request)) as string | undefined;

/** The commit message for these changes, generated once. */
export const generateCommitMessage = (request: CommitMessageRequest) =>
  generate(
    commitMessageKey(request),
    async () => {
      const rememberMessage = trackCommitMessage(
        request.projectPath,
        request.branch ?? null,
      );
      const { commitMessage } = await apiClient.gitCommitMessage(
        {
          includeUnstaged: request.includeUnstaged,
          model: request.model,
          modelSpeed: request.modelSpeed,
          projectPath: request.projectPath,
          provider: request.provider,
          reasoningEffort: request.reasoningEffort,
        },
        {},
      );
      return rememberMessage(commitMessage.trim());
    },
    (message) => message.length > 0,
  );

/** Pull request details already generated for this request, if any. */
export const cachedPullRequestDetails = (request: PullRequestDetailsRequest) =>
  answers.get(pullRequestDetailsKey(request)) as
    | ProjectGitPullRequestDetailsResponse
    | undefined;

/** Pull request details for this request, generated once. */
export const generatePullRequestDetails = (
  request: PullRequestDetailsRequest,
) =>
  generate(
    pullRequestDetailsKey(request),
    () =>
      apiClient.gitPullRequestDetails(
        {
          baseBranch: request.baseBranch,
          includeUnstaged: request.includeUnstaged,
          model: request.model,
          modelSpeed: request.modelSpeed,
          nextStep: request.nextStep,
          projectPath: request.projectPath,
          provider: request.provider,
          reasoningEffort: request.reasoningEffort,
        },
        {},
      ),
    (details) => Boolean(details.title || details.description),
  );

/**
 * Generates the project's commit message ahead of time (a turn ended), from
 * its current full status, so the Changes tab finds it ready. Never fails.
 */
export const warmProjectCommitMessage = async ({
  includeUnstaged = true,
  projectPath,
  ...settings
}: GitGenerationSettings & {
  includeUnstaged?: boolean;
  projectPath: string;
}) => {
  try {
    // Read now: the turn that just ended may have changed files after the
    // last status read, and a delayed panel refresh may not have run yet.
    const status = await readProjectResource(
      projectResourceKey("gitStatus", projectPath, {
        params: { detail: "full" },
      }),
      { force: true },
    );
    const changes = selectCommitChanges(status.changes, includeUnstaged);
    if (changes.length === 0) return "";
    return await generateCommitMessage({
      ...settings,
      branch: status.branch,
      snapshot: status.changes,
      changes,
      includeUnstaged,

      projectPath,
    });
  } catch {
    return "";
  }
};

/** Forgets every generated text (tests). */
export const clearGeneratedGitText = () => {
  answers.clear();
  pending.clear();
  clearRecentCommitMessages();
};
