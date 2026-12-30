import { randomUUID } from "node:crypto";

const HIGH_WATERMARK = 256 * 1024;
const LOW_WATERMARK = 64 * 1024;
const BATCH_CHARACTERS = 32 * 1024;
const BATCH_DELAY_MS = 4;
/** How long a paused shell waits for an acknowledgment before it goes on. */
export const STALL_TIMEOUT_MS = 5_000;

// Count UTF-16 code units consistently across the Electron bridge. Only an
// acknowledgment of a known batch can release its outstanding budget, or a
// stall: a paused shell blocks whatever runs in it, input included, so a
// client that stops acknowledging slows the shell but never stops it.
export function createTerminalOutput({ sessionId, send, pause, resume }) {
  const generation = randomUUID();
  const pending = new Map();
  let chunks = [];
  let queued = 0;
  let outstanding = 0;
  let sequence = 0;
  let timer = null;
  let stallTimer = null;
  let paused = false;
  let disposed = false;
  let peakOutstanding = 0;
  let pausedAt = 0;
  let pauseDurationMs = 0;
  let maxAcknowledgmentMs = 0;

  function flush() {
    clearTimeout(timer);
    timer = null;
    if (disposed || queued === 0) return;
    const chunk = chunks.join("");
    chunks = [];
    queued = 0;
    const batch = ++sequence;
    pending.set(batch, { length: chunk.length, sentAt: performance.now() });
    send("terminal:data", { sessionId, generation, sequence: batch, chunk });
  }

  function resumeShell() {
    clearTimeout(stallTimer);
    stallTimer = null;
    if (!paused) return;
    paused = false;
    pauseDurationMs += performance.now() - pausedAt;
    resume();
  }

  function awaitAcknowledgment() {
    clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      // Clients can still be sent these batches (terminal-stream.js retains
      // them); they no longer count against the shell.
      pending.clear();
      outstanding = queued;
      resumeShell();
    }, STALL_TIMEOUT_MS);
  }

  function write(chunk) {
    if (disposed || !chunk) return;
    outstanding += chunk.length;
    peakOutstanding = Math.max(peakOutstanding, outstanding);
    if (!paused && outstanding >= HIGH_WATERMARK) {
      paused = true;
      pausedAt = performance.now();
      pause();
      awaitAcknowledgment();
    }
    // Bound individual IPC messages, including unusually large source chunks.
    for (let offset = 0; offset < chunk.length; ) {
      const part = chunk.slice(offset, offset + BATCH_CHARACTERS - queued);
      chunks.push(part);
      queued += part.length;
      offset += part.length;
      if (queued >= BATCH_CHARACTERS) flush();
    }
    if (queued && timer === null) timer = setTimeout(flush, BATCH_DELAY_MS);
  }

  function acknowledge(event) {
    if (disposed || event.generation !== generation) return;
    if (typeof event.sequence !== "number" || event.sequence <= 0) return;
    // Batches are delivered in order, so acknowledging `event.sequence` also
    // clears any earlier sequences whose ack was lost or evicted on reconnect.
    let acked = false;
    const now = performance.now();
    for (const [seq, batch] of pending) {
      if (seq > event.sequence) break;
      pending.delete(seq);
      outstanding = Math.max(0, outstanding - batch.length);
      maxAcknowledgmentMs = Math.max(maxAcknowledgmentMs, now - batch.sentAt);
      acked = true;
    }
    if (!acked) return;
    if (!paused) return;
    if (outstanding <= LOW_WATERMARK) resumeShell();
    else awaitAcknowledgment();
  }

  function dispose() {
    disposed = true;
    clearTimeout(timer);
    timer = null;
    clearTimeout(stallTimer);
    stallTimer = null;
    chunks = [];
    pending.clear();
    queued = 0;
    outstanding = 0;
  }

  return {
    acknowledge,
    dispose,
    flush,
    write,
    getDiagnostics: () => ({
      sessionId,
      outstanding,
      queued,
      pendingBatches: pending.size,
      paused,
      peakOutstanding,
      maxAcknowledgmentMs,
      pauseDurationMs:
        pauseDurationMs + (paused ? performance.now() - pausedAt : 0),
    }),
  };
}
