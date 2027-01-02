/**
 * Generated git text on the host: the commit message a model writes for a
 * project's changes.
 *
 * One module owns what it is written from, the prompt it is asked with and
 * how the model's answer is cleaned up. Commit messages are remembered by
 * the changes they describe and the model settings, and a request under way
 * is shared: every client following the host warms the same message when a
 * turn ends.
 *
 * The model and the status and diff reads are passed in as ports: the
 * provider registry and git in production, fakes in tests.
 */
import { selectCommitChanges } from "@dream/protocol/git-changes.js";
import { getProvider } from "../providers/registry.js";
import {
  getProjectGitBulkCachedDiff,
  getProjectGitBulkDiff,
  getProjectGitChangesFingerprint,
  listProjectGitChanges,
} from "./core.js";
import { hashContent } from "./files.js";

/** The longest diff a commit message prompt carries. */
const COMMIT_MESSAGE_DIFF_MAX_CHARS = 20_000;
/** How many commit messages the host remembers. */
const COMMIT_MESSAGE_CACHE_MAX_ENTRIES = 30;

const COMMIT_MESSAGE_INSTRUCTION =
  "You write concise, accurate git commit subjects. Return only the subject line.";

const trimmedText = (value) => (typeof value === "string" ? value.trim() : "");

/** The first non-empty line of a model's answer, trimmed. */
const firstLine = (value) =>
  String(value ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) ?? "";

const sanitizeCommitMessage = (value) =>
  firstLine(value)
    .replace(/^commit message:\s*/i, "")
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim();

const truncateCommitMessageDiff = (diffText) =>
  diffText.length <= COMMIT_MESSAGE_DIFF_MAX_CHARS
    ? diffText
    : `${diffText.slice(0, COMMIT_MESSAGE_DIFF_MAX_CHARS)}\n\n[diff truncated]`;

const buildCommitMessagePrompt = ({
  changes,
  customInstructions,
  diffText,
}) => {
  const instructions = trimmedText(customInstructions);
  return [
    "Generate one concise git commit subject for these changes.",
    "Use imperative mood, no markdown, no quotes, no trailing period.",
    "Be specific about behavior, not just filenames.",
    "Return only the commit subject.",
    instructions ? `User instructions: ${instructions}` : null,
    "",
    "Changed files:",
    changes.map((change) => `- ${change.status}: ${change.path}`).join("\n"),
    "",
    "Diff:",
    truncateCommitMessageDiff(diffText),
  ]
    .filter((part) => part !== null)
    .join("\n");
};

/**
 * @typedef {{
 *   model?: string | null,
 *   modelSpeed?: string,
 *   provider?: string,
 *   reasoningEffort?: string | null,
 * }} GenerationSettings
 *
 * @typedef {GenerationSettings & {
 *   projectPath: string,
 *   prompt: string,
 *   system: string,
 * }} GenerateTextRequest
 */

/**
 * Generated git text over its ports.
 * @param {{
 *   generateText?: (request: GenerateTextRequest) => Promise<string>,
 *   readStatus?: (projectPath: string) => Promise<{ changes: any[] }>,
 *   readDiff?: (projectPath: string, changes: any[], options: { includeUnstaged: boolean }) => Promise<string>,
 *   warn?: (message: string, error: unknown) => void,
 *   cacheSize?: number,
 * }} [ports]
 */
export const createGeneratedGitText = ({
  // One-shot text through the chat's provider (see providers/registry.js).
  generateText = ({ provider, ...options }) =>
    getProvider(provider).generateText(options),
  readStatus = (projectPath) => listProjectGitChanges(projectPath),
  readDiff = (projectPath, changes, { includeUnstaged }) =>
    includeUnstaged
      ? getProjectGitBulkDiff(projectPath, changes)
      : getProjectGitBulkCachedDiff(projectPath, changes),
  warn = (message, error) => console.warn(message, error),
  cacheSize = COMMIT_MESSAGE_CACHE_MAX_ENTRIES,
} = {}) => {
  /** Commit messages with text, oldest written first. */
  const commitMessages = new Map();
  /** Commit messages being generated, by the same key. */
  const commitMessageRequests = new Map();

  const rememberCommitMessage = (key, message) => {
    commitMessages.set(key, message);
    if (commitMessages.size <= cacheSize) {
      return;
    }
    const oldestKey = commitMessages.keys().next().value;
    if (oldestKey) {
      commitMessages.delete(oldestKey);
    }
  };

  /**
   * One subject line for the changes a commit takes, or "" when there are
   * none, their diff is empty or the model gave nothing. Remembered by those
   * changes, their full diff and the settings. Callers join a request
   * already under way for the same key. A failure is logged and
   * answers "", or is thrown with `throwOnError`; it is never remembered.
   * @param {string} projectPath
   * @param {GenerationSettings & {
   *   customInstructions?: string | null,
   *   includeUnstaged?: boolean,
   *   throwOnError?: boolean,
   * }} [options]
   * @returns {Promise<string>}
   */
  const commitMessage = async (
    projectPath,
    {
      includeUnstaged = true,
      customInstructions = "",
      model = "",
      modelSpeed = "standard",
      provider = "openai",
      reasoningEffort,
      throwOnError = false,
    } = {},
  ) => {
    const status = await readStatus(projectPath);
    const changes = selectCommitChanges(status.changes, includeUnstaged);
    if (changes.length === 0) {
      return "";
    }

    // The same counts and paths can describe opposite edits. Read once
    // per caller and use exactly this diff for both identity and prompt.
    let diffText;
    try {
      diffText = await readDiff(projectPath, changes, { includeUnstaged });
    } catch (error) {
      warn("[git] Unable to read commit diff:", error);
      if (throwOnError) throw error;
      return "";
    }
    if (!diffText.trim()) return "";
    const key = getProjectGitChangesFingerprint(changes, {
      diffHash: hashContent(diffText),
      customInstructions,
      includeUnstaged,
      model,
      modelSpeed,
      projectPath,
      provider,
      reasoningEffort,
    });
    const remembered = commitMessages.get(key);
    if (remembered) {
      return remembered;
    }

    const existingRequest = commitMessageRequests.get(key);
    if (existingRequest) {
      try {
        return await existingRequest;
      } catch (error) {
        if (throwOnError) {
          throw error;
        }
        return "";
      }
    }

    const request = (async () => {
      return sanitizeCommitMessage(
        await generateText({
          model,
          modelSpeed,
          projectPath,
          prompt: buildCommitMessagePrompt({
            changes,
            customInstructions,
            diffText,
          }),
          provider,
          reasoningEffort,
          system: COMMIT_MESSAGE_INSTRUCTION,
        }),
      );
    })();
    commitMessageRequests.set(key, request);

    try {
      const message = await request;
      if (message) {
        rememberCommitMessage(key, message);
      }
      return message;
    } catch (error) {
      warn("[git] AI commit message generation failed:", error);
      if (throwOnError) {
        throw error;
      }
      return "";
    } finally {
      commitMessageRequests.delete(key);
    }
  };

  return { commitMessage };
};

/** The host's generated git text, over its providers and git. */
export const generatedGitText = createGeneratedGitText();
