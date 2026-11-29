import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execCliCommand, isCliCommandAvailable } from "../shared/cli.js";
import {
  execAntigravityCliCommand,
  getAntigravityCliUnavailableMessage,
  isAntigravityCliAvailable,
} from "./antigravity-cli.js";
import { claudeAuth } from "./claude-auth.js";
import { readCodexChatGptAuthTokens } from "./codex-auth.js";
import { grokAuth } from "./grok-auth.js";
import { openCodeAuth } from "./opencode-auth.js";
import { withOpenCodeServer } from "./opencode-server.js";

const OPENAI_CODEX_CHATGPT_USAGE_URL =
  "https://chatgpt.com/backend-api/wham/usage";
const CLAUDE_OAUTH_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const OPENCODE_STATS_DAYS = 30;
const OPENCODE_STATS_MODEL_LIMIT = 10;
const OPENCODE_STATS_SERVER_TIMEOUT_MS = 10_000;
const OPENCODE_GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
const OPENCODE_GO_USAGE_REQUEST_TIMEOUT_MS = 15_000;
const GROK_CLI_CHAT_PROXY_DEFAULT_BASE_URL =
  "https://cli-chat-proxy.grok.com/v1";
const GROK_TOKEN_AUTH_VALUE = "xai-grok-cli";
const GROK_USAGE_REQUEST_TIMEOUT_MS = 15_000;
/** How long a provider's usage request may take. */
const USAGE_REQUEST_TIMEOUT_MS = 15_000;
const PROVIDER_USAGE_SESSION_FILE_LIMIT = 80;
const ANSI_ESCAPE_PATTERN = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);

/**
 * The last good usage limits each provider answered, for when a live read
 * fails (readUsageLimits). A turn that reports its rate limits updates them
 * too (storeProviderUsageLimitSnapshot). Each is a full result.
 */
const providerUsageLimitSnapshots = new Map();

const toFiniteNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

const normalizeResetAt = (value) => {
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
  }

  const number = toFiniteNumber(value);
  if (number === null || number <= 0) {
    return null;
  }

  return new Date(
    number > 1_000_000_000_000 ? number : number * 1000,
  ).toISOString();
};

const getUsageWindowSeconds = (entry) => {
  const seconds = toFiniteNumber(entry?.limit_window_seconds);
  if (seconds !== null && seconds > 0) {
    return seconds;
  }

  const minutes = toFiniteNumber(entry?.window_minutes);
  if (minutes !== null && minutes > 0) {
    return minutes * 60;
  }

  return null;
};

const formatUsageWindowLabel = (seconds, fallbackLabel) => {
  if (seconds === 18_000) {
    return "5h limit";
  }

  if (seconds === 604_800) {
    return "Weekly limit";
  }

  if (!seconds) {
    return fallbackLabel;
  }

  if (seconds % 604_800 === 0) {
    const weeks = seconds / 604_800;
    return `${weeks}w limit`;
  }

  if (seconds % 86_400 === 0) {
    const days = seconds / 86_400;
    return days === 7 ? "Weekly limit" : `${days}d limit`;
  }

  if (seconds % 3600 === 0) {
    return `${seconds / 3600}h limit`;
  }

  if (seconds % 60 === 0) {
    return `${seconds / 60}m limit`;
  }

  return fallbackLabel;
};

const normalizeUsageLimitWindow = (entry, fallbackLabel) => {
  if (!entry || typeof entry !== "object") {
    return null;
  }

  const usedPercent =
    toFiniteNumber(entry.used_percent) ??
    toFiniteNumber(entry.used_percentage) ??
    toFiniteNumber(entry.usedPercent);
  if (usedPercent === null) {
    return null;
  }

  const windowSeconds = getUsageWindowSeconds(entry);

  return {
    label: formatUsageWindowLabel(windowSeconds, fallbackLabel),
    resetAfterSeconds:
      toFiniteNumber(entry.reset_after_seconds) ??
      toFiniteNumber(entry.resetAfterSeconds),
    resetAt:
      normalizeResetAt(entry.reset_at) ??
      normalizeResetAt(entry.resets_at) ??
      normalizeResetAt(entry.resetAt),
    usedPercent,
  };
};

const normalizeProviderRateLimits = (rateLimits) => {
  if (!rateLimits || typeof rateLimits !== "object") {
    return [];
  }

  return [
    normalizeUsageLimitWindow(
      rateLimits.primary_window ?? rateLimits.primary,
      "Primary limit",
    ),
    normalizeUsageLimitWindow(
      rateLimits.secondary_window ?? rateLimits.secondary,
      "Secondary limit",
    ),
  ].filter(Boolean);
};

const makeUsageLimitsResult = ({
  error = null,
  limits = [],
  modelStats = [],
  note = null,
  provider,
  source = "unavailable",
  status = limits.length > 0 ? "ok" : "unavailable",
  stats = [],
  toolStats = [],
}) => ({
  error,
  fetchedAt: new Date().toISOString(),
  limits,
  modelStats,
  note,
  provider,
  source,
  stats,
  status,
  toolStats,
});

export const storeProviderUsageLimitSnapshot = (
  provider,
  rateLimits,
  source,
) => {
  const limits = normalizeProviderRateLimits(rateLimits);
  if (limits.length === 0) {
    return;
  }

  providerUsageLimitSnapshots.set(
    provider,
    makeUsageLimitsResult({ limits, provider, source, status: "ok" }),
  );
};

/**
 * One provider's usage limits, by the ladder every provider follows:
 *
 *   1. `readLive`, remembered when it answers. It returns what
 *      `makeUsageLimitsResult` takes, less `provider`, and throws when it
 *      has no answer (no limit windows is no answer).
 *   2. Failing that, the last good answer, with the error.
 *   3. Failing that, `fallback` (limits the CLI left on disk), with the
 *      error.
 *   4. Failing that, nothing, with the error (`failureMessage` words it).
 *
 * `label` names the provider in the messages a non-Error failure gets.
 */
export const readUsageLimits = async ({
  fallback,
  failureMessage,
  label,
  provider,
  readLive,
}) => {
  try {
    const result = makeUsageLimitsResult({ ...(await readLive()), provider });
    providerUsageLimitSnapshots.set(provider, result);
    return result;
  } catch (error) {
    const message =
      error instanceof Error ? error.message : `${label} usage failed.`;
    const remembered = providerUsageLimitSnapshots.get(provider);
    if (remembered) {
      return { ...remembered, error: message };
    }
    const local = await fallback?.();
    if (local) {
      return makeUsageLimitsResult({ ...local, error: message, provider });
    }
    return makeUsageLimitsResult({
      error:
        failureMessage?.(error) ??
        (error instanceof Error
          ? error.message
          : `Unable to fetch ${label} usage limits.`),
      provider,
    });
  }
};

/** The latest limits a CLI left in its session files, as `source`. */
const readLocalUsageLimits = async (rootPaths, source) => {
  const snapshot = await readLatestRateLimitsFromFiles(rootPaths);
  return snapshot ? { limits: snapshot.limits, source } : null;
};

export const findRateLimitsObject = (value, depth = 0) => {
  if (!value || typeof value !== "object" || depth > 6) {
    return null;
  }

  if (value.rate_limits && typeof value.rate_limits === "object") {
    return value.rate_limits;
  }

  if (value.rate_limit && typeof value.rate_limit === "object") {
    return value.rate_limit;
  }

  if (value.rateLimits && typeof value.rateLimits === "object") {
    return value.rateLimits;
  }

  if (value.rateLimit && typeof value.rateLimit === "object") {
    return value.rateLimit;
  }

  for (const child of Object.values(value)) {
    const found = findRateLimitsObject(child, depth + 1);
    if (found) {
      return found;
    }
  }

  return null;
};

const SESSION_SCAN_CONCURRENCY = 16;
const SESSION_TAIL_MAX_BYTES = 256 * 1024;

const readFileTailUtf8 = async (
  filePath,
  maxBytes = SESSION_TAIL_MAX_BYTES,
) => {
  const handle = await fs.open(filePath, "r");
  try {
    const stats = await handle.stat();
    if (stats.size <= maxBytes) {
      return await handle.readFile("utf8");
    }
    const offset = stats.size - maxBytes;
    const buffer = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes, offset);
    const text = buffer.subarray(0, bytesRead).toString("utf8");
    // Drop the likely truncated first line when starting mid-file.
    const firstNewline = text.indexOf("\n");
    return firstNewline >= 0 ? text.slice(firstNewline + 1) : text;
  } finally {
    await handle.close();
  }
};

const collectRecentJsonFiles = async (rootPath, maxFiles) => {
  const files = [];
  const queue = [rootPath];

  while (queue.length > 0) {
    const directories = queue.splice(0, SESSION_SCAN_CONCURRENCY);
    await Promise.all(
      directories.map(async (directory) => {
        let entries;
        try {
          entries = await fs.readdir(directory, { withFileTypes: true });
        } catch {
          return;
        }

        const candidateFiles = [];
        for (const entry of entries) {
          const entryPath = path.join(directory, entry.name);
          if (entry.isDirectory()) {
            queue.push(entryPath);
          } else if (entry.isFile() && /\.(jsonl|json)$/i.test(entry.name)) {
            candidateFiles.push(entryPath);
          }
        }

        for (
          let offset = 0;
          offset < candidateFiles.length;
          offset += SESSION_SCAN_CONCURRENCY
        ) {
          const batch = candidateFiles.slice(
            offset,
            offset + SESSION_SCAN_CONCURRENCY,
          );
          await Promise.all(
            batch.map(async (entryPath) => {
              try {
                const stats = await fs.stat(entryPath);
                files.push({ mtimeMs: stats.mtimeMs, path: entryPath });
              } catch {
                // Ignore files that disappear while scanning.
              }
            }),
          );
        }
      }),
    );
  }

  return files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, maxFiles);
};

const readLatestRateLimitsFromFiles = async (rootPaths) => {
  const files = (
    await Promise.all(
      rootPaths.map((rootPath) =>
        collectRecentJsonFiles(rootPath, PROVIDER_USAGE_SESSION_FILE_LIMIT),
      ),
    )
  )
    .flat()
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, PROVIDER_USAGE_SESSION_FILE_LIMIT);

  for (const file of files) {
    let contents;
    try {
      contents = file.path.toLowerCase().endsWith(".jsonl")
        ? await readFileTailUtf8(file.path)
        : await fs.readFile(file.path, "utf8");
    } catch {
      continue;
    }

    const lines = contents.split(/\r?\n/).filter(Boolean).reverse();
    for (const line of lines) {
      if (!line.includes("{")) {
        continue;
      }
      try {
        const parsed = JSON.parse(line);
        const rateLimits = findRateLimitsObject(parsed);
        if (rateLimits) {
          const limits = normalizeProviderRateLimits(rateLimits);
          if (limits.length > 0) {
            return {
              file: file.path,
              limits,
            };
          }
        }
      } catch {
        // Session logs can contain non-JSON diagnostic lines.
      }
    }
  }

  return null;
};

const stripAnsi = (value) =>
  String(value ?? "").replace(ANSI_ESCAPE_PATTERN, "");

const parseOpenCodeStatsRow = (value) => {
  const match = value.match(/^(.+?)\s{2,}(.+)$/);
  if (!match) {
    return null;
  }

  return {
    label: match[1].trim(),
    value: match[2].trim(),
  };
};

const parseOpenCodeStatsOutput = (value) => {
  const sectionHeaders = new Set([
    "OVERVIEW",
    "COST & TOKENS",
    "MODEL USAGE",
    "TOOL USAGE",
  ]);
  const stats = [];
  const modelStats = [];
  const toolStats = [];
  let section = null;
  let currentModel = null;

  const finishModel = () => {
    if (currentModel?.id && currentModel.stats.length > 0) {
      modelStats.push(currentModel);
    }
    currentModel = null;
  };

  for (const rawLine of stripAnsi(value).split(/\r?\n/)) {
    const content = rawLine.replace(/[│]/g, "").trim();
    if (!content || /^[┌┐└┘├┤─\s]+$/u.test(content)) {
      continue;
    }

    if (sectionHeaders.has(content)) {
      finishModel();
      section = content;
      continue;
    }

    if (section === "OVERVIEW" || section === "COST & TOKENS") {
      const row = parseOpenCodeStatsRow(content);
      if (row) {
        stats.push(row);
      }
      continue;
    }

    if (section !== "MODEL USAGE") {
      if (section === "TOOL USAGE") {
        const toolMatch = content.match(/^(\S+)\s+.*?(\d+\s+\([^)]+\))$/);
        if (toolMatch) {
          toolStats.push({
            label: toolMatch[1].trim(),
            value: toolMatch[2].trim(),
          });
        }
      }
      continue;
    }

    const row = parseOpenCodeStatsRow(content);
    if (row && currentModel) {
      currentModel.stats.push(row);
      continue;
    }

    if (content.includes("/")) {
      finishModel();
      currentModel = {
        id: content,
        stats: [],
      };
    }
  }

  finishModel();
  return { modelStats, stats, toolStats };
};

const getOpenCodeRequestQuery = (projectPath) => {
  const directory =
    typeof projectPath === "string" && projectPath.trim()
      ? projectPath.trim()
      : null;

  return directory ? { directory } : undefined;
};

const getOpenCodeSessionTimestamp = (session) => {
  const updated = toFiniteNumber(session?.time?.updated);
  if (updated !== null) {
    return updated;
  }

  return toFiniteNumber(session?.time?.created) ?? 0;
};

const getOpenCodeMessageTimestamp = (message) => {
  const created = toFiniteNumber(message?.time?.created);
  if (created !== null) {
    return created;
  }

  return toFiniteNumber(message?.time?.completed) ?? 0;
};

const formatCompactNumber = (value) => {
  const number = Math.max(0, Math.round(Number(value) || 0));
  if (number < 1000) {
    return String(number);
  }

  return new Intl.NumberFormat("en-US", {
    maximumFractionDigits: 1,
    notation: "compact",
  }).format(number);
};

const formatCost = (value, digits = 2) =>
  `$${Math.max(0, Number(value) || 0).toFixed(digits)}`;

const getMessageTokenTotal = (tokens) =>
  (toFiniteNumber(tokens?.input) ?? 0) +
  (toFiniteNumber(tokens?.output) ?? 0) +
  (toFiniteNumber(tokens?.reasoning) ?? 0) +
  (toFiniteNumber(tokens?.cache?.read) ?? 0) +
  (toFiniteNumber(tokens?.cache?.write) ?? 0);

const createOpenCodeStatsRows = ({ totals }) => {
  return [
    { label: "Total Cost", value: formatCost(totals.cost, 2) },
    { label: "Messages", value: String(totals.messages) },
    { label: "Sessions", value: String(totals.sessions) },
    { label: "Tokens", value: formatCompactNumber(totals.tokenTotal) },
  ];
};

const createOpenCodeModelStats = (modelTotals) =>
  [...modelTotals.entries()]
    .sort(([, left], [, right]) => right.messages - left.messages)
    .slice(0, OPENCODE_STATS_MODEL_LIMIT)
    .map(([id, totals]) => ({
      id,
      stats: [
        { label: "Messages", value: String(totals.messages) },
        { label: "Input Tokens", value: formatCompactNumber(totals.input) },
        { label: "Output Tokens", value: formatCompactNumber(totals.output) },
        { label: "Cache Read", value: formatCompactNumber(totals.cacheRead) },
        { label: "Cache Write", value: formatCompactNumber(totals.cacheWrite) },
        { label: "Cost", value: formatCost(totals.cost, 4) },
      ],
    }));

const createOpenCodeToolStats = (toolTotals) => {
  const total = [...toolTotals.values()].reduce((sum, count) => sum + count, 0);
  if (total === 0) {
    return [];
  }

  return [...toolTotals.entries()]
    .sort(([, left], [, right]) => right - left)
    .slice(0, OPENCODE_STATS_MODEL_LIMIT)
    .map(([label, count]) => ({
      label,
      value: `${count} (${((count / total) * 100).toFixed(1)}%)`,
    }));
};

const fetchOpenCodeUsageStatsWithSdk = async ({ projectPath } = {}) => {
  const query = getOpenCodeRequestQuery(projectPath);
  const since = Date.now() - OPENCODE_STATS_DAYS * 24 * 60 * 60 * 1000;
  return withOpenCodeServer(
    { timeoutMs: OPENCODE_STATS_SERVER_TIMEOUT_MS },
    async (client) => {
      const sessionsResult = await client.session.list(
        query ? { query } : undefined,
      );
      const sessions = Array.isArray(sessionsResult.data)
        ? sessionsResult.data
        : [];
      const recentSessions = sessions.filter(
        (session) => getOpenCodeSessionTimestamp(session) >= since,
      );
      const totals = {
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        cost: 0,
        inputTokens: 0,
        messages: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        sessions: recentSessions.length,
        tokenTotal: 0,
      };
      const modelTotals = new Map();
      const toolTotals = new Map();

      for (const session of recentSessions) {
        const messagesResult = await client.session.messages({
          path: { id: session.id },
          query: {
            ...(query ?? {}),
          },
        });
        const messages = Array.isArray(messagesResult.data)
          ? messagesResult.data
          : [];

        for (const entry of messages) {
          const info = entry?.info;
          if (!info || getOpenCodeMessageTimestamp(info) < since) {
            continue;
          }

          totals.messages += 1;

          for (const part of entry.parts ?? []) {
            if (part?.type !== "tool" || typeof part.tool !== "string") {
              continue;
            }

            toolTotals.set(part.tool, (toolTotals.get(part.tool) ?? 0) + 1);
          }

          if (info.role !== "assistant") {
            continue;
          }

          const cost = toFiniteNumber(info.cost) ?? 0;
          const input = toFiniteNumber(info.tokens?.input) ?? 0;
          const output = toFiniteNumber(info.tokens?.output) ?? 0;
          const reasoning = toFiniteNumber(info.tokens?.reasoning) ?? 0;
          const cacheRead = toFiniteNumber(info.tokens?.cache?.read) ?? 0;
          const cacheWrite = toFiniteNumber(info.tokens?.cache?.write) ?? 0;
          const tokenTotal = getMessageTokenTotal(info.tokens);

          totals.cost += cost;
          totals.inputTokens += input;
          totals.outputTokens += output;
          totals.reasoningTokens += reasoning;
          totals.cacheReadTokens += cacheRead;
          totals.cacheWriteTokens += cacheWrite;
          totals.tokenTotal += tokenTotal;

          const modelId = [info.providerID, info.modelID]
            .filter((value) => typeof value === "string" && value.trim())
            .join("/");
          if (!modelId) {
            continue;
          }

          const model = modelTotals.get(modelId) ?? {
            cacheRead: 0,
            cacheWrite: 0,
            cost: 0,
            input: 0,
            messages: 0,
            output: 0,
          };
          model.cacheRead += cacheRead;
          model.cacheWrite += cacheWrite;
          model.cost += cost;
          model.input += input;
          model.messages += 1;
          model.output += output;
          modelTotals.set(modelId, model);
        }
      }

      if (
        totals.sessions === 0 &&
        totals.messages === 0 &&
        modelTotals.size === 0
      ) {
        throw new Error("OpenCode returned no usage stats.");
      }

      const hasProjectScope = typeof query?.directory === "string";
      return makeUsageLimitsResult({
        modelStats: createOpenCodeModelStats(modelTotals),
        note: `Local ${OPENCODE_STATS_DAYS}d usage${hasProjectScope ? " for this project" : ""}.`,
        provider: "opencode",
        source: "opencode sdk",
        stats: createOpenCodeStatsRows({
          totals,
        }),
        status: "ok",
        toolStats: createOpenCodeToolStats(toolTotals),
      });
    },
  );
};

const fetchOpenCodeUsageStatsWithCli = async ({ projectPath } = {}) => {
  const hasProjectPath = typeof projectPath === "string" && projectPath.trim();
  const args = [
    "stats",
    "--days",
    String(OPENCODE_STATS_DAYS),
    "--models",
    String(OPENCODE_STATS_MODEL_LIMIT),
    ...(hasProjectPath ? ["--project", ""] : []),
  ];
  const result = await execCliCommand("opencode", args, {
    ...(hasProjectPath ? { cwd: projectPath.trim() } : {}),
    maxBuffer: 10 * 1024 * 1024,
  });
  const parsed = parseOpenCodeStatsOutput(`${result.stdout}\n${result.stderr}`);
  if (parsed.stats.length === 0 && parsed.modelStats.length === 0) {
    throw new Error("OpenCode returned no usage stats.");
  }

  return makeUsageLimitsResult({
    modelStats: parsed.modelStats,
    note: `Local ${OPENCODE_STATS_DAYS}d usage${hasProjectPath ? " for this project" : ""}.`,
    provider: "opencode",
    source: "opencode stats",
    stats: parsed.stats,
    status: "ok",
    toolStats: parsed.toolStats,
  });
};

const normalizeOpenCodeGoUsageWindow = (entry, label) => {
  if (!entry || typeof entry !== "object") {
    return null;
  }

  const usedPercent = normalizeUsageUtilizationPercent(
    entry.percent ?? entry.usagePercent ?? entry.used_percent,
  );
  if (usedPercent === null) {
    return null;
  }

  return {
    label,
    resetAfterSeconds:
      toFiniteNumber(entry.resetInSec) ??
      toFiniteNumber(entry.reset_after_seconds),
    resetAt:
      normalizeResetAt(entry.resetsAt) ??
      normalizeResetAt(entry.resetAt) ??
      normalizeResetAt(entry.resets_at),
    usedPercent,
  };
};

export const normalizeOpenCodeGoUsageLimits = (payload) => {
  const usage =
    payload?.usage && typeof payload.usage === "object"
      ? payload.usage
      : payload;

  return [
    normalizeOpenCodeGoUsageWindow(
      usage?.rolling ?? usage?.rolling5h ?? usage?.five_hour,
      "Go 5h limit",
    ),
    normalizeOpenCodeGoUsageWindow(usage?.weekly, "Go weekly limit"),
    normalizeOpenCodeGoUsageWindow(usage?.monthly, "Go monthly limit"),
  ].filter(Boolean);
};

const fetchOpenCodeGoUsagePayload = async (apiKey) => {
  const response = await fetch(OPENCODE_GO_USAGE_URL, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    method: "GET",
    signal: AbortSignal.timeout(OPENCODE_GO_USAGE_REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    throw new Error(`OpenCode Go usage request failed (${response.status}).`);
  }

  return response.json();
};

export const fetchOpenCodeGoUsageLimits = async () => {
  const apiKey = await openCodeAuth.readGoApiKey();
  if (!apiKey) {
    return null;
  }

  return readUsageLimits({
    label: "OpenCode Go",
    provider: "opencode-go",
    readLive: async () => {
      const payload = await fetchOpenCodeGoUsagePayload(apiKey);
      const limits = normalizeOpenCodeGoUsageLimits(payload);
      if (limits.length === 0) {
        throw new Error("OpenCode Go returned no usage limit windows.");
      }
      return { limits, source: "opencode go" };
    },
  });
};

const mergeOpenCodeGoUsageLimits = (statsResult, goResult) => {
  if (!goResult) {
    return statsResult;
  }

  const limits = goResult.limits ?? [];
  const errors = [statsResult.error, goResult.error].filter(Boolean);
  const hasStats =
    statsResult.stats.length > 0 || statsResult.modelStats.length > 0;

  return {
    ...statsResult,
    error: errors.length > 0 ? errors.join(" ") : null,
    limits,
    source:
      limits.length > 0 && statsResult.status === "ok"
        ? `${goResult.source} + ${statsResult.source}`
        : limits.length > 0
          ? goResult.source
          : statsResult.source,
    status: limits.length > 0 || hasStats ? "ok" : "unavailable",
  };
};

export const fetchOpenCodeUsageStats = async ({ projectPath } = {}) => {
  const [statsResult, goResult] = await Promise.all([
    fetchOpenCodeLocalUsageStats({ projectPath }),
    fetchOpenCodeGoUsageLimits(),
  ]);

  return mergeOpenCodeGoUsageLimits(statsResult, goResult);
};

const fetchOpenCodeLocalUsageStats = async ({ projectPath } = {}) => {
  const installed = await isCliCommandAvailable("opencode");
  if (!installed) {
    return makeUsageLimitsResult({
      error: "OpenCode CLI is not installed or not available on PATH.",
      provider: "opencode",
    });
  }

  try {
    return await fetchOpenCodeUsageStatsWithSdk({ projectPath });
  } catch (error) {
    try {
      const result = await fetchOpenCodeUsageStatsWithCli({ projectPath });
      return {
        ...result,
        error:
          error instanceof Error
            ? `SDK usage failed: ${error.message}`
            : "SDK usage failed.",
      };
    } catch (fallbackError) {
      return makeUsageLimitsResult({
        error:
          fallbackError instanceof Error
            ? fallbackError.message
            : error instanceof Error
              ? error.message
              : "Unable to fetch OpenCode usage stats.",
        provider: "opencode",
      });
    }
  }
};

export const fetchOpenAiUsageLimits = async () => {
  const tokens = await readCodexChatGptAuthTokens();
  if (!tokens) {
    return makeUsageLimitsResult({
      error: "Run `codex login` to fetch Codex usage limits.",
      provider: "openai",
    });
  }

  return readUsageLimits({
    fallback: () =>
      readLocalUsageLimits(
        [
          path.join(os.homedir(), ".codex", "sessions"),
          path.join(os.homedir(), ".codex", "archived_sessions"),
        ],
        "codex session",
      ),
    label: "Codex",
    provider: "openai",
    readLive: async () => {
      const headers = {
        Authorization: `Bearer ${tokens.accessToken}`,
        "Content-Type": "application/json",
      };
      if (tokens.chatgptAccountId) {
        headers["ChatGPT-Account-Id"] = tokens.chatgptAccountId;
      }

      const response = await fetch(OPENAI_CODEX_CHATGPT_USAGE_URL, {
        headers,
        method: "GET",
        signal: AbortSignal.timeout(USAGE_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`Codex usage request failed (${response.status}).`);
      }

      const payload = await response.json();
      const limits = normalizeProviderRateLimits(
        payload.rate_limit ?? payload.rate_limits,
      );
      if (limits.length === 0) {
        throw new Error("Codex returned no usage limit windows.");
      }
      return { limits, source: "codex" };
    },
  });
};

const fetchClaudeUsageWithToken = async (accessToken) => {
  const response = await fetch(CLAUDE_OAUTH_USAGE_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "anthropic-beta": "oauth-2025-04-20",
    },
    method: "GET",
    signal: AbortSignal.timeout(USAGE_REQUEST_TIMEOUT_MS),
  });

  if (!response.ok) {
    const error = new Error(
      `Claude usage request failed (${response.status}).`,
    );
    error.status = response.status;
    throw error;
  }

  return response.json();
};

const normalizeUsageUtilizationPercent = (value) => {
  const number = toFiniteNumber(value);
  if (number === null) {
    return null;
  }

  return number > 0 && number <= 1 ? number * 100 : number;
};

const normalizeClaudeUsageWindow = (entry, label) => {
  if (!entry || typeof entry !== "object") {
    return null;
  }

  const usedPercent = normalizeUsageUtilizationPercent(
    entry.utilization ?? entry.used_percent ?? entry.used_percentage,
  );
  if (usedPercent === null) {
    return null;
  }

  return {
    label,
    resetAfterSeconds:
      toFiniteNumber(entry.reset_after_seconds) ??
      toFiniteNumber(entry.resetAfterSeconds),
    resetAt:
      normalizeResetAt(entry.resets_at) ??
      normalizeResetAt(entry.reset_at) ??
      normalizeResetAt(entry.resetAt),
    usedPercent,
  };
};

const getClaudeScopedLimitName = (scope) => {
  const name =
    scope?.model?.display_name ??
    scope?.model?.id ??
    scope?.surface?.display_name ??
    scope?.surface?.id ??
    scope?.surface;
  return typeof name === "string" && name.trim() ? name.trim() : null;
};

// Model-scoped weekly limits (e.g. Fable) only appear in the `limits` array.
const normalizeClaudeScopedWeeklyLimits = (limits) => {
  if (!Array.isArray(limits)) {
    return [];
  }

  return limits
    .filter((entry) => entry?.kind === "weekly_scoped")
    .map((entry) => {
      const name = getClaudeScopedLimitName(entry.scope);
      if (!name) {
        return null;
      }

      return normalizeClaudeUsageWindow(
        { resets_at: entry.resets_at, utilization: entry.percent },
        `${name} weekly limit`,
      );
    })
    .filter(Boolean);
};

export const normalizeClaudeUsageLimits = (payload) => {
  const windows = [
    normalizeClaudeUsageWindow(payload?.five_hour, "5h limit"),
    normalizeClaudeUsageWindow(payload?.seven_day, "Weekly limit"),
    ...normalizeClaudeScopedWeeklyLimits(payload?.limits),
  ].filter(Boolean);
  const seenLabels = new Set();

  return windows.filter((window) => {
    if (seenLabels.has(window.label)) {
      return false;
    }
    seenLabels.add(window.label);
    return true;
  });
};

const readClaudeSessionUsageLimits = () =>
  readLocalUsageLimits(
    [path.join(os.homedir(), ".claude", "projects")],
    "claude session",
  );

export const fetchAnthropicUsageLimits = async () => {
  const credentials = await claudeAuth.read();
  if (!credentials) {
    // Without a login only what Claude Code left on disk can be shown.
    const local = await readClaudeSessionUsageLimits();
    return makeUsageLimitsResult({
      ...(local ?? {
        error:
          "Claude usage limit windows are unavailable. Claude Code can still be connected and working normally when it does not expose local rate-limit data.",
      }),
      provider: "anthropic",
    });
  }

  return readUsageLimits({
    fallback: readClaudeSessionUsageLimits,
    label: "Claude",
    provider: "anthropic",
    readLive: async () => {
      // A refused token (401 or 429) is refreshed once; see claude-auth.js.
      const payload = await claudeAuth.withAccessToken(
        credentials,
        fetchClaudeUsageWithToken,
      );
      const limits = normalizeClaudeUsageLimits(payload);
      if (limits.length === 0) {
        throw new Error("Claude returned no usage limit windows.");
      }
      return { limits, source: "claude" };
    },
  });
};

const getGrokCliProxyBaseUrl = () =>
  (
    process.env.GROK_CLI_CHAT_PROXY_BASE_URL?.trim() ||
    GROK_CLI_CHAT_PROXY_DEFAULT_BASE_URL
  ).replace(/\/+$/, "");

const getCentValue = (value) => {
  if (value && typeof value === "object") {
    return toFiniteNumber(value.val ?? value.value);
  }

  return toFiniteNumber(value);
};

const getGrokPeriodWindow = (config) => {
  const period = config?.currentPeriod ?? config?.current_period;
  const start =
    period?.start ?? config?.billingPeriodStart ?? config?.billing_period_start;
  const end =
    period?.end ?? config?.billingPeriodEnd ?? config?.billing_period_end;
  const startMs = start ? Date.parse(start) : Number.NaN;
  const endMs = end ? Date.parse(end) : Number.NaN;
  const windowSeconds =
    Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs
      ? null
      : Math.round((endMs - startMs) / 1000);
  const periodType = String(period?.type ?? period?.period_type ?? "");

  let fallbackLabel = "Credits";
  if (/weekly/i.test(periodType)) {
    fallbackLabel = "Weekly limit";
  } else if (/monthly/i.test(periodType)) {
    fallbackLabel = "Monthly limit";
  } else if (
    windowSeconds !== null &&
    windowSeconds >= 20 * 86_400 &&
    windowSeconds <= 45 * 86_400
  ) {
    fallbackLabel = "Monthly limit";
  } else if (
    windowSeconds !== null &&
    windowSeconds >= 4 * 86_400 &&
    windowSeconds <= 12 * 86_400
  ) {
    fallbackLabel = "Weekly limit";
  }

  return {
    fallbackLabel,
    resetAt: normalizeResetAt(end),
    windowSeconds: fallbackLabel === "Credits" ? windowSeconds : null,
  };
};

const getGrokUsedPercent = (config) => {
  const percent = toFiniteNumber(
    config?.creditUsagePercent ?? config?.credit_usage_percent,
  );
  if (percent !== null) {
    return percent;
  }

  const used = getCentValue(config?.used);
  const limit = getCentValue(config?.monthlyLimit ?? config?.monthly_limit);
  if (used !== null && limit !== null && limit > 0) {
    return (used / limit) * 100;
  }

  if (
    config?.currentPeriod ||
    config?.current_period ||
    config?.billingPeriodEnd ||
    config?.billing_period_end
  ) {
    return 0;
  }

  return null;
};

const isGrokBuildProduct = (value) =>
  /grok[\s_-]*build/i.test(String(value ?? ""));

const getGrokSubscriptionTier = (payload, settings) => {
  const tier =
    settings?.subscription_tier_display ??
    settings?.subscriptionTierDisplay ??
    payload?.subscription_tier ??
    payload?.subscriptionTier ??
    payload?.subscription_tier_display;
  return typeof tier === "string" && tier.trim() ? tier.trim() : null;
};

export const normalizeGrokUsageLimits = (payload, settings = null) => {
  const config =
    payload?.config && typeof payload.config === "object"
      ? payload.config
      : payload && typeof payload === "object"
        ? payload
        : null;
  if (!config) {
    return { limits: [], note: null, stats: [] };
  }

  const { fallbackLabel, resetAt, windowSeconds } = getGrokPeriodWindow(config);
  const usedPercent = getGrokUsedPercent(config);
  const limits = [];

  if (usedPercent !== null) {
    limits.push({
      label: formatUsageWindowLabel(windowSeconds, fallbackLabel),
      resetAfterSeconds: null,
      resetAt,
      usedPercent,
    });
  }

  const products = Array.isArray(config.productUsage)
    ? config.productUsage
    : Array.isArray(config.product_usage)
      ? config.product_usage
      : [];
  for (const product of products) {
    const productPercent = toFiniteNumber(
      product?.usagePercent ?? product?.usage_percent,
    );
    if (
      productPercent === null ||
      !isGrokBuildProduct(product?.product) ||
      (usedPercent !== null && Math.abs(productPercent - usedPercent) < 0.5)
    ) {
      continue;
    }

    limits.push({
      label: "Build limit",
      resetAfterSeconds: null,
      resetAt,
      usedPercent: productPercent,
    });
  }

  const stats = [];
  const prepaid = getCentValue(config.prepaidBalance ?? config.prepaid_balance);
  if (prepaid !== null && prepaid > 0) {
    stats.push({
      label: "Prepaid credits",
      value: formatCost(prepaid / 100),
    });
  }

  const onDemandCap = getCentValue(config.onDemandCap ?? config.on_demand_cap);
  const onDemandUsed = getCentValue(
    config.onDemandUsed ?? config.on_demand_used,
  );
  if (onDemandCap !== null && onDemandCap > 0) {
    stats.push({
      label: "Extra usage",
      value: `${formatCost((onDemandUsed ?? 0) / 100)} / ${formatCost(onDemandCap / 100)}`,
    });
  }

  return {
    limits,
    note: getGrokSubscriptionTier(payload, settings),
    stats,
  };
};

const createGrokUsageHeaders = (credentials) => {
  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${credentials.accessToken}`,
    "X-XAI-Token-Auth": GROK_TOKEN_AUTH_VALUE,
  };
  if (credentials.userId) {
    headers["x-userid"] = credentials.userId;
  }

  return headers;
};

const fetchGrokJson = async (url, headers) => {
  const response = await fetch(url, {
    headers,
    method: "GET",
    signal: AbortSignal.timeout(GROK_USAGE_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    const error = new Error(`Grok usage request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }

  return response.json();
};

export const fetchGrokUsageLimits = async () => {
  const credentials = await grokAuth.read();
  if (!credentials) {
    return makeUsageLimitsResult({
      error: "Run `grok login` to fetch Grok usage limits.",
      provider: "grok",
    });
  }

  const headers = createGrokUsageHeaders(credentials);
  const baseUrl = getGrokCliProxyBaseUrl();

  return readUsageLimits({
    // A login that lapsed is said as such.
    failureMessage: (error) =>
      error?.status === 401 || error?.status === 403
        ? "Run `grok login` to fetch Grok usage limits."
        : undefined,
    label: "Grok",
    provider: "grok",
    readLive: async () => {
      const [payload, settings] = await Promise.all([
        fetchGrokJson(`${baseUrl}/billing?format=credits`, headers),
        fetchGrokJson(`${baseUrl}/settings`, headers).catch(() => null),
      ]);
      const { limits, note, stats } = normalizeGrokUsageLimits(
        payload,
        settings,
      );
      if (limits.length === 0 && stats.length === 0) {
        throw new Error("Grok returned no usage limit windows.");
      }
      return { limits, note, source: "grok", stats, status: "ok" };
    },
  });
};

const antigravityWindowRank = (window) =>
  window === "5h" ? 0 : window === "weekly" ? 1 : 2;

export const normalizeAntigravityUsageLimits = (payload) => {
  const data = payload?.command?.data ?? payload;
  const groups = Array.isArray(data?.groups) ? data.groups : [];
  const limits = [];

  for (const group of groups) {
    const groupName = group?.name || "Models";
    const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
    const orderedBuckets = buckets
      .map((bucket, index) => ({ bucket, index }))
      .sort(
        (left, right) =>
          antigravityWindowRank(left.bucket?.window) -
            antigravityWindowRank(right.bucket?.window) ||
          left.index - right.index,
      );
    for (const { bucket } of orderedBuckets) {
      const remainingFraction = toFiniteNumber(bucket?.remaining_fraction);
      const usedPercent =
        remainingFraction !== null
          ? Math.max(
              0,
              Math.min(100, Math.round((1 - remainingFraction) * 100)),
            )
          : null;
      if (usedPercent === null) continue;

      const windowLabel =
        bucket.window === "5h"
          ? "5h limit"
          : bucket.window === "weekly"
            ? "Weekly limit"
            : bucket.name || bucket.window;
      const label = `${groupName} · ${windowLabel}`;

      limits.push({
        label,
        resetAfterSeconds: null,
        resetAt: normalizeResetAt(bucket.reset_time),
        usedPercent,
      });
    }
  }

  const note = typeof data?.description === "string" ? data.description : null;
  return { limits, note, stats: [] };
};

export const fetchAntigravityUsageLimits = async () => {
  if (!(await isAntigravityCliAvailable())) {
    return makeUsageLimitsResult({
      error: getAntigravityCliUnavailableMessage(),
      provider: "antigravity",
    });
  }

  return readUsageLimits({
    label: "Antigravity",
    provider: "antigravity",
    readLive: async () => {
      const result = await execAntigravityCliCommand(
        ["-p", "/usage", "--output-format", "json"],
        {
          closeStdin: true,
          timeout: 15_000,
        },
      );
      const text = `${result.stdout}\n${result.stderr}`;
      const jsonMatch = text.match(/\{[\s\S]*\}/);
      if (!jsonMatch) {
        throw new Error("Invalid Antigravity usage response.");
      }
      const payload = JSON.parse(jsonMatch[0]);
      const { limits, note, stats } = normalizeAntigravityUsageLimits(payload);
      if (limits.length === 0) {
        throw new Error("Antigravity returned no usage limit windows.");
      }
      return { limits, note, source: "cli", stats, status: "ok" };
    },
  });
};
