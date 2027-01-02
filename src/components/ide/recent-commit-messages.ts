/**
 * While an agent edits a worktree, offer the last generated draft even
 * across status reads and panel remounts. Normal generation still checks
 * the current diff. Keep the draft editable when the user narrows the
 * commit to staged changes. A commit or a clean tree retires the draft.
 */
const keyFor = (projectPath: string, branch: string | null) =>
  JSON.stringify([projectPath, branch]);

const messages = new Map<string, { message: string; order: number }>();
const listeners = new Set<(projectPath: string) => void>();
let sequence = 0;

export const recentCommitMessage = (
  projectPath: string,
  branch: string | null,
) => messages.get(keyFor(projectPath, branch))?.message ?? "";

export const subscribeRecentCommitMessages = (
  listener: (projectPath: string) => void,
) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** A generation started before the next turn can finish during it. */
export const trackCommitMessage = (
  projectPath: string,
  branch: string | null,
) => {
  const key = keyFor(projectPath, branch);
  const entry = messages.get(key) ?? { message: "", order: 0 };
  const order = ++sequence;
  messages.delete(key);
  messages.set(key, entry);
  if (messages.size > 50) {
    const oldest = messages.keys().next().value;
    if (oldest !== undefined) messages.delete(oldest);
  }
  return (message: string) => {
    if (message && messages.get(key) === entry && entry.order < order) {
      entry.order = order;
      entry.message = message;
      for (const listener of listeners) listener(projectPath);
    }
    return message;
  };
};

export const forgetCommitMessages = (
  projectPath: string,
  branch: string | null,
) => {
  if (messages.delete(keyFor(projectPath, branch))) {
    for (const listener of listeners) listener(projectPath);
  }
};

export const clearRecentCommitMessages = () => messages.clear();
