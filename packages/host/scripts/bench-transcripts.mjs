import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { createTurnRegistry } from "../src/api/chat/turn-registry.js";
import { loadChatMessagesJson } from "../src/host/catalog-store.js";
import { readTranscriptPageJson } from "../src/host/transcript-page.js";

const agents = 10;
const chunks = 2048;
const chunkBytes = 1024;
const messageCount = 2000;
function timings(run) {
  for (let i = 0; i < 5; i++) run();
  const samples = Array.from({ length: 40 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  }).sort((a, b) => a - b);
  return { medianMs: +samples[20].toFixed(3), p95Ms: +samples[37].toFixed(3) };
}

function transcripts() {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE chat_messages (chat_id TEXT, id TEXT, sort_order INTEGER, payload TEXT, PRIMARY KEY(chat_id,sort_order,id))",
    );
    const insert = db.prepare("INSERT INTO chat_messages VALUES ('c',?,?,?)");
    for (let i = 0; i < messageCount; i++) {
      const id = `m${i}`;
      insert.run(
        id,
        i,
        JSON.stringify({
          id,
          role: i % 2 ? "assistant" : "user",
          parts: [{ type: "text", text: "x".repeat(2048) }],
        }),
      );
    }
    const full = () => loadChatMessagesJson(db, "c");
    const page = () => readTranscriptPageJson(db, { chatId: "c" });
    return {
      messageCount,
      fullBytes: Buffer.byteLength(full()),
      pageBytes: Buffer.byteLength(page()),
      full: timings(full),
      page: timings(page),
    };
  } finally {
    db.close();
  }
}

async function replay() {
  const registry = createTurnRegistry();
  const streams = [];
  const ids = Array.from({ length: agents }, (_, i) => `agent-${i}`);
  global.gc?.();
  const baseline = process.memoryUsage();
  const completions = ids.map((chatId) =>
    registry.run({
      chatId,
      run: () =>
        new Response(
          new ReadableStream({
            start(controller) {
              streams.push(controller);
            },
          }),
        ),
    }),
  );
  for (let n = 0; n < chunks; n++) {
    for (const controller of streams)
      controller.enqueue(new Uint8Array(chunkBytes).fill(n % 256));
    if (n % 64 === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  await new Promise((resolve) => setImmediate(resolve));
  global.gc?.();
  const peak = process.memoryUsage();
  const started = performance.now();
  const responses = ids.map((id) => registry.resume(id));
  for (const controller of streams) controller.close();
  const bytes = await Promise.all(
    responses.map(async (res) => {
      let total = 0;
      for await (const chunk of res.body) total += chunk.byteLength;
      return total;
    }),
  );
  await Promise.all(completions);
  return {
    agents,
    chunks,
    chunkBytes,
    replayedBytes: bytes.reduce((sum, n) => sum + n, 0),
    arrayBufferDelta: peak.arrayBuffers - baseline.arrayBuffers,
    heapDelta: peak.heapUsed - baseline.heapUsed,
    resumeAllMs: +(performance.now() - started).toFixed(2),
  };
}
console.log(
  JSON.stringify(
    {
      node: process.version,
      transcripts: transcripts(),
      replay: await replay(),
    },
    null,
    2,
  ),
);
