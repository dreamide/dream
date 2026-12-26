import os from "node:os";
import path from "node:path";
import { claudeAuth } from "./claude-auth.js";
import {
  makeUsageLimitsResult,
  normalizeResetAt,
  normalizeUsageUtilizationPercent,
  readLocalUsageLimits,
  readUsageLimits,
  toFiniteNumber,
  USAGE_REQUEST_TIMEOUT_MS,
} from "./usage-policy.js";

const CLAUDE_OAUTH_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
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
