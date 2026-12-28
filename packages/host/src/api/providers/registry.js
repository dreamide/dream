// The provider registry: one record per agent provider, holding everything
// the rest of the server used to branch on `provider === "..."` for.
//
//   checkReady()        is the CLI installed and logged in
//   stream(options)     run a chat turn (a Response streaming the turn)
//   generateText(opts)  one-shot prompt -> text, for titles and git text
//   titleModel(fallback) the model to title a chat with; null = local title
//   fork(options)       a native fork of a branch source's session, on the
//                       providers whose capabilities say `nativeFork`
//   fetchModels / fetchUsageLimits
//   capabilities        shared with the renderer (provider-capabilities.js)
//
//   validateDelegatedModel(model) optional check before queuing child work.
// Provider-specific CLI discovery and update strategies live beside the
// registry. A shared operation asks the record which policies it supports.
import {
  getProviderCapabilities,
  PROVIDER_IDS,
} from "@dream/protocol/provider-capabilities.js";
import { streamAntigravityResponse } from "../chat/antigravity-stream.js";
import { streamClaudeResponse } from "../chat/claude-stream.js";
import { streamCodexAppServerResponse } from "../chat/codex-app-server.js";
import { streamGrokResponse } from "../chat/grok-stream.js";
import { forkClaudeSession, forkCodexThread } from "../chat/native-fork.js";
import { streamOpenCodeResponse } from "../chat/opencode-stream.js";
import { isCliCommandAvailable } from "../shared/cli.js";
import { createTimedCache } from "../shared/cli-catalog.js";
import {
  getAntigravityCliUnavailableMessage,
  isAntigravityCliAvailable,
} from "./antigravity-cli.js";
import { readCodexAccessToken } from "./codex-auth.js";
import {
  runAntigravityPrompt,
  runClaudePrompt,
  runCodexPrompt,
  runGrokTextPrompt,
  runOpenCodePrompt,
} from "./generate-text.js";
import {
  fetchAnthropicModels,
  fetchAntigravityModels,
  fetchGrokModels,
  fetchOpenAiModels,
  fetchOpenCodeModels,
} from "./provider-models.js";
import {
  fetchAnthropicUsageLimits,
  fetchAntigravityUsageLimits,
  fetchGrokUsageLimits,
  fetchOpenAiUsageLimits,
  fetchOpenCodeGoUsageLimits,
  fetchOpenCodeUsageStats,
} from "./usage-limits.js";

const notReady = (message, status = 400) => ({ message, status });

// Usage limits under the CLI catalog's policy (cli-catalog.js): every open
// usage popover polls, and OpenCode's answer starts a server, so an answer
// is shared for 30 seconds and a read under way by everyone who asks.
const USAGE_LIMITS_TTL_MS = 30_000;
const usageLimits = createTimedCache({
  isMiss: () => false,
  ttlMs: USAGE_LIMITS_TTL_MS,
});
// The overview updates countdowns every minute, but only needs a fresh
// plan every five minutes. Retry login hints and errors on the next poll.
const planLimits = createTimedCache({
  ttlMs: 5 * 60_000,
  missTtlMs: USAGE_LIMITS_TTL_MS,
  isMiss: (result) => result.status !== "ok" || !!result.error,
});
const sharedUsageLimits =
  (id, read, readPlan) =>
  ({ planOnly, force } = {}) => {
    const full = () => usageLimits.get(id, read, { force });
    return planOnly ? planLimits.get(id, readPlan ?? full, { force }) : full();
  };

const requireCli = (command, message) => async () =>
  (await isCliCommandAvailable(command)) ? null : notReady(message);

const requireTitleModel = (providerLabel) => (fallbackModel) => {
  const model = fallbackModel?.trim();
  if (!model) {
    throw new Error(`No ${providerLabel} title model is available.`);
  }
  return model;
};

const checkCodexReady = async () => {
  if (!(await isCliCommandAvailable("codex"))) {
    return notReady("Codex CLI is not installed or not available on PATH.");
  }
  if (!(await readCodexAccessToken())) {
    return notReady(
      "Codex login not found. Run `codex login` and try again.",
      401,
    );
  }
  return null;
};

const checkAntigravityReady = async () =>
  (await isAntigravityCliAvailable())
    ? null
    : notReady(getAntigravityCliUnavailableMessage());

const withCapabilities = (record) => ({
  ...getProviderCapabilities(record.id),
  ...record,
});

const providers = {
  openai: withCapabilities({
    id: "openai",
    checkReady: checkCodexReady,
    stream: (options) => streamCodexAppServerResponse(options),
    fork: (options) => forkCodexThread(options),
    generateText: (options) => runCodexPrompt(options),
    titleModel: requireTitleModel("OpenAI"),
    fetchModels: (options) => fetchOpenAiModels(options),
    fetchUsageLimits: sharedUsageLimits("openai", () =>
      fetchOpenAiUsageLimits(),
    ),
  }),
  anthropic: withCapabilities({
    id: "anthropic",
    checkReady: requireCli(
      "claude",
      "Claude Code CLI is not installed or not available on PATH.",
    ),
    stream: (options) => streamClaudeResponse(options),
    fork: (options) => forkClaudeSession(options),
    generateText: (options) => runClaudePrompt(options),
    titleModel: (fallbackModel) => fallbackModel?.trim() || "haiku",
    fetchModels: (options) => fetchAnthropicModels(options),
    fetchUsageLimits: sharedUsageLimits("anthropic", () =>
      fetchAnthropicUsageLimits(),
    ),
  }),
  opencode: withCapabilities({
    id: "opencode",
    checkReady: requireCli(
      "opencode",
      "OpenCode CLI is not installed or not available on PATH.",
    ),
    stream: (options) => streamOpenCodeResponse(options),
    generateText: (options) => runOpenCodePrompt(options),
    titleModel: requireTitleModel("OpenCode"),
    fetchModels: (options) => fetchOpenCodeModels(options),
    fetchUsageLimits: sharedUsageLimits(
      "opencode",
      () => fetchOpenCodeUsageStats(),
      () => fetchOpenCodeGoUsageLimits(),
    ),
  }),
  grok: withCapabilities({
    id: "grok",
    checkReady: requireCli(
      "grok",
      "Grok Build CLI is not installed or not available on PATH. Install it, then run `grok login`.",
    ),
    stream: (options) => streamGrokResponse(options),
    generateText: (options) => runGrokTextPrompt(options),
    titleModel: (fallbackModel) => fallbackModel?.trim() || null,
    fetchModels: (options) => fetchGrokModels(options),
    fetchUsageLimits: sharedUsageLimits("grok", () => fetchGrokUsageLimits()),
  }),
  antigravity: withCapabilities({
    id: "antigravity",
    checkReady: checkAntigravityReady,
    // The CLI accepts a model id or display label. An empty inventory
    // cannot establish that a requested model is unavailable.
    async validateDelegatedModel(requested) {
      const { models } = await this.fetchModels();
      const model = requested.trim().toLowerCase();
      if (
        models.length &&
        !models.some(
          ({ id, label }) =>
            id.toLowerCase() === model || label.toLowerCase() === model,
        )
      ) {
        throw new Error(
          `Invalid Antigravity model ${JSON.stringify(requested)}. Available model IDs: ${models.map(({ id }) => id).join(", ")}.`,
        );
      }
    },
    stream: (options) => streamAntigravityResponse(options),
    generateText: (options) => runAntigravityPrompt(options),
    titleModel: (fallbackModel) => fallbackModel?.trim() || null,
    fetchModels: (options) => fetchAntigravityModels(options),
    fetchUsageLimits: sharedUsageLimits("antigravity", () =>
      fetchAntigravityUsageLimits(),
    ),
  }),
};

export const getProvider = (id) => {
  const provider = providers[id];
  if (!provider) {
    throw new Error(`Unknown agent provider: ${String(id)}`);
  }
  return provider;
};

export const listProviders = () => PROVIDER_IDS.map(getProvider);
