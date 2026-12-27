import {
  execCliCommand,
  getCliVersion,
  isCliCommandAvailable,
} from "../shared/cli.js";
import { openCodeAuth } from "./opencode-auth.js";
import { withOpenCodeServer } from "./opencode-server.js";
import {
  formatCost,
  makeUsageLimitsResult,
  normalizeResetAt,
  readUsageLimits,
  toFiniteNumber,
} from "./usage-policy.js";

const OPENCODE_STATS_DAYS = 30;
const OPENCODE_STATS_MODEL_LIMIT = 10;
const OPENCODE_STATS_SERVER_TIMEOUT_MS = 10_000;
const OPENCODE_GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
const OPENCODE_GO_USAGE_REQUEST_TIMEOUT_MS = 15_000;
const ANSI_ESCAPE_PATTERN = new RegExp(
  `${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`,
  "g",
);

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

// OpenCode 2 changed both the flags and the layout of the text report.
// Its JSON report counts steps per model, not messages.
const parseOpenCodeStatsJson = (stdout) => {
  const report = JSON.parse(stdout);
  const rows = ({ cost, tokens, steps }) => [
    { label: "Steps", value: String(steps) },
    {
      label: "Tokens",
      value: formatCompactNumber(getMessageTokenTotal(tokens)),
    },
    { label: "Cost", value: formatCost(cost, 4) },
  ];
  return {
    stats: [
      { label: "Sessions", value: String(report.sessions) },
      { label: "Prompts", value: String(report.prompts) },
      ...rows(report),
    ],
    modelStats: (report.models ?? []).map((entry) => ({
      id: [entry.model.providerID, entry.model.id, entry.model.variant]
        .filter(Boolean)
        .join("/"),
      stats: rows(entry),
    })),
    toolStats: createOpenCodeToolStats(
      new Map(
        (report.tools?.usage ?? []).map((tool) => [tool.name, tool.calls]),
      ),
    ),
  };
};

const fetchOpenCodeUsageStatsWithCli = async ({ projectPath } = {}) => {
  const hasProjectPath = typeof projectPath === "string" && projectPath.trim();
  const version = await getCliVersion("opencode");
  const modern = Number(version?.match(/(\d+)\./)?.[1]) >= 2;
  const args = [
    "stats",
    "--days",
    String(OPENCODE_STATS_DAYS),
    "--models",
    ...(modern ? ["--json", "--limit"] : []),
    String(OPENCODE_STATS_MODEL_LIMIT),
    ...(hasProjectPath ? ["--project", modern ? "." : ""] : []),
  ];
  const result = await execCliCommand("opencode", args, {
    ...(hasProjectPath ? { cwd: projectPath.trim() } : {}),
    maxBuffer: 10 * 1024 * 1024,
  });
  const parsed = modern
    ? parseOpenCodeStatsJson(result.stdout)
    : parseOpenCodeStatsOutput(`${result.stdout}\n${result.stderr}`);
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

  const usedPercent = toFiniteNumber(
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

const readOpenCodeGoUsageLimits = async () => {
  const apiKey = await openCodeAuth.readGoApiKey();
  if (!apiKey) {
    return null;
  }

  return readUsageLimits({
    label: "OpenCode Go",
    provider: "opencode",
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

export const fetchOpenCodeGoUsageLimits = async () =>
  (await readOpenCodeGoUsageLimits()) ??
  makeUsageLimitsResult({
    error: "Run `opencode auth login` and select OpenCode Go.",
    provider: "opencode",
  });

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
    readOpenCodeGoUsageLimits(),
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
