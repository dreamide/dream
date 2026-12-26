import { promises as fs } from "node:fs";
import path from "node:path";
/** How long a provider's usage request may take. */
export const USAGE_REQUEST_TIMEOUT_MS = 15_000;
const PROVIDER_USAGE_SESSION_FILE_LIMIT = 80;
/**
 * The last good usage limits each provider answered, for when a live read
 * fails (readUsageLimits). A turn that reports its rate limits updates them
 * too (storeProviderUsageLimitSnapshot). Each is a full result.
 */
const providerUsageLimitSnapshots = new Map();

export const toFiniteNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export const normalizeResetAt = (value) => {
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

export const formatCost = (value, digits = 2) =>
  `$${Math.max(0, Number(value) || 0).toFixed(digits)}`;

export const formatUsageWindowLabel = (seconds, fallbackLabel) => {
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

export const normalizeProviderRateLimits = (rateLimits) => {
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

export const makeUsageLimitsResult = ({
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
export const readLocalUsageLimits = async (rootPaths, source) => {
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

export const normalizeUsageUtilizationPercent = (value) => {
  const number = toFiniteNumber(value);
  if (number === null) {
    return null;
  }

  return number > 0 && number <= 1 ? number * 100 : number;
};
