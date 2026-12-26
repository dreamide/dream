import {
  execAntigravityCliCommand,
  getAntigravityCliUnavailableMessage,
  isAntigravityCliAvailable,
} from "./antigravity-cli.js";
import {
  makeUsageLimitsResult,
  normalizeResetAt,
  readUsageLimits,
  toFiniteNumber,
} from "./usage-policy.js";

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
