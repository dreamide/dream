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

const quotaWindows = [
  [/\b(5h|5-hour|five hour)\b/i, "5h limit"],
  [/\bweekly\b/i, "Weekly limit"],
  [/\bdaily\b/i, "Daily limit"],
  [/\bmonthly\b/i, "Monthly limit"],
];

const quotaGroupName = (group) => {
  const name = (group.name || group.displayName || "").trim();
  if (/gemini/i.test(name)) return "Gemini";
  if (/claude/i.test(name) && /gpt/i.test(name)) return "Claude & GPT";
  return name || "Quota";
};

const quotaBucket = (bucket) => {
  if (!bucket || bucket.disabled) return [];
  const remaining = toFiniteNumber(
    bucket.remaining_fraction ??
      bucket.remainingFraction ??
      bucket.remaining?.remaining_fraction ??
      bucket.remaining?.remainingFraction,
  );
  if (remaining === null) return [];

  const id = bucket.id || bucket.bucketId;
  const name = bucket.name || bucket.displayName;
  const rank = quotaWindows.findIndex(([pattern]) =>
    pattern.test([bucket.window, id, name].join(" ")),
  );
  const resetAt = normalizeResetAt(bucket.reset_time ?? bucket.resetTime);
  return [
    {
      order: rank < 0 ? quotaWindows.length : rank,
      label:
        quotaWindows[rank]?.[1] ?? (name || id || bucket.window || "Usage"),
      resetAfterSeconds: null,
      resetAt: resetAt && Date.parse(resetAt) > 0 ? resetAt : null,
      usedPercent: Math.max(0, Math.min(100, 100 - remaining * 100)),
    },
  ];
};

export const normalizeAntigravityUsageLimits = (payload) => {
  const data = payload?.command?.data ?? payload;
  const groups = Array.isArray(data?.groups) ? data.groups : [];
  const active = groups.flatMap((group) => {
    if (!Array.isArray(group?.buckets)) return [];
    const buckets = group.buckets
      .flatMap(quotaBucket)
      .sort((a, b) => a.order - b.order);
    return buckets.length ? [{ name: quotaGroupName(group), buckets }] : [];
  });
  const limits = [];
  for (const { name, buckets } of active) {
    for (const { order: _, ...bucket } of buckets) {
      const label =
        active.length > 1 ? `${bucket.label} (${name})` : bucket.label;
      if (!limits.some((limit) => limit.label === label)) {
        limits.push({ ...bucket, label });
      }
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
