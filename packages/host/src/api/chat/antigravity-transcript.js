// Tail Antigravity CLI's on-disk conversation transcript while `agy --output-format stream-json`
// is head-of-line blocked on a still-running background tool step (`run_command`, `schedule`, etc.).
//
// Antigravity's stream-json emitter waits for an ACTIVE tool step at `step_index` N to finish
// before emitting any step N+1, even though the language server continues executing later steps
// (initial replies, cron iterations, follow-up tool calls) and appends them immediately to
// `<cliDir>/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl` (or `transcript.jsonl`).

import { promises as fs } from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { getAntigravityCliDirectory } from "../skills/antigravity-skills.js";

const DEFAULT_POLL_INTERVAL_MS = 500;
const READ_CHUNK_BYTES = 64 * 1024;
const SAFE_CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const TRANSCRIPT_TIMESTAMP_PREFIX =
  /^(?:Created At: [^\r\n]*\r?\n)?(?:Completed At: [^\r\n]*\r?\n)?/;

export const resolveAntigravityTranscriptPaths = (
  conversationId,
  { cliDirectory } = {},
) => {
  if (
    typeof conversationId !== "string" ||
    !SAFE_CONVERSATION_ID.test(conversationId)
  ) {
    return null;
  }

  const baseDir = cliDirectory ?? getAntigravityCliDirectory();
  if (!baseDir) {
    return null;
  }

  const logsDir = path.join(
    baseDir,
    "brain",
    conversationId,
    ".system_generated",
    "logs",
  );

  return {
    compactPath: path.join(logsDir, "transcript.jsonl"),
    fullPath: path.join(logsDir, "transcript_full.jsonl"),
  };
};

const parseCompactArgValue = (value) => {
  if (typeof value !== "string") {
    return value;
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
};

export const parseTranscriptToolArgs = (rawArgs, { compact = false } = {}) => {
  if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
    return {};
  }
  if (!compact) {
    return { ...rawArgs };
  }
  const parsed = {};
  for (const [key, value] of Object.entries(rawArgs)) {
    parsed[key] = parseCompactArgValue(value);
  }
  return parsed;
};

export const formatTranscriptToolOutput = (content) => {
  if (typeof content !== "string") {
    return undefined;
  }
  return content.replace(TRANSCRIPT_TIMESTAMP_PREFIX, "");
};

const statIfFile = async (filePath) => {
  try {
    const stats = await fs.stat(filePath);
    return stats.isFile() ? stats : null;
  } catch {
    return null;
  }
};

export const createAntigravityTranscriptFollower = ({
  conversationId,
  cliDirectory,
  onEntry,
  pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
  signal,
}) => {
  const paths = resolveAntigravityTranscriptPaths(conversationId, {
    cliDirectory,
  });

  let active = false;
  let closed = false;
  let reading = false;
  let timer = null;
  let selectedFile = null;
  let offset = 0;
  let remainder = "";
  let decoder = new StringDecoder("utf8");

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const resetReader = () => {
    offset = 0;
    remainder = "";
    decoder = new StringDecoder("utf8");
  };

  const scheduleNext = () => {
    if (!active || closed || signal?.aborted || timer !== null) {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      void poll();
    }, pollIntervalMs);
    timer.unref?.();
  };

  const resolveFile = async () => {
    if (!paths) {
      return null;
    }
    if (selectedFile) {
      const stats = await statIfFile(selectedFile.filePath);
      return stats ? { ...selectedFile, size: stats.size } : null;
    }
    const fullStats = await statIfFile(paths.fullPath);
    if (fullStats) {
      selectedFile = { compact: false, filePath: paths.fullPath };
      return { ...selectedFile, size: fullStats.size };
    }
    const compactStats = await statIfFile(paths.compactPath);
    if (compactStats) {
      selectedFile = { compact: true, filePath: paths.compactPath };
      return { ...selectedFile, size: compactStats.size };
    }
    return null;
  };

  const consumeChunk = (text, compact) => {
    remainder += text;
    const lines = remainder.split(/\r?\n/);
    remainder = lines.pop() ?? "";
    for (const line of lines) {
      if (!active || closed || signal?.aborted) {
        return;
      }
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      let entry;
      try {
        entry = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (entry && typeof entry === "object") {
        onEntry(entry, { compact });
      }
    }
  };

  const poll = async () => {
    if (!active || closed || reading || signal?.aborted) {
      return;
    }
    reading = true;
    try {
      const target = await resolveFile();
      if (!target || !active || closed || signal?.aborted) {
        return;
      }
      if (target.size < offset) {
        resetReader();
      }
      if (target.size === offset) {
        return;
      }

      const handle = await fs.open(target.filePath, "r");
      try {
        const buffer = Buffer.allocUnsafe(READ_CHUNK_BYTES);
        while (active && !closed && !signal?.aborted) {
          const { bytesRead } = await handle.read(
            buffer,
            0,
            buffer.length,
            offset,
          );
          if (bytesRead <= 0) {
            break;
          }
          offset += bytesRead;
          consumeChunk(
            decoder.write(buffer.subarray(0, bytesRead)),
            target.compact,
          );
        }
      } finally {
        await handle.close().catch(() => {});
      }
    } catch {
      // Missing or transient transcript files must never fail the live CLI turn.
    } finally {
      reading = false;
      scheduleNext();
    }
  };

  const close = () => {
    closed = true;
    active = false;
    clearTimer();
    signal?.removeEventListener("abort", close);
  };

  if (signal?.aborted) {
    closed = true;
  } else {
    signal?.addEventListener("abort", close, { once: true });
  }

  return {
    close,
    start: () => {
      if (closed || !paths || signal?.aborted || active) {
        return;
      }
      active = true;
      void poll();
    },
    stop: () => {
      active = false;
      clearTimer();
    },
  };
};
