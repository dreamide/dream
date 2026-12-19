import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, test, vi } from "vitest";
import { AcpConnection } from "./acp-connection.js";

const createFakeChild = () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = vi.fn(() => {
    queueMicrotask(() => child.emit("close", 0));
  });
  const sent = [];
  let buf = "";
  child.stdin.on("data", (chunk) => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) sent.push(JSON.parse(line));
    }
  });
  return {
    child,
    sent,
    sendFromAgent: (msg) => child.stdout.write(`${JSON.stringify(msg)}\n`),
  };
};

test("AcpConnection supports timeout-free requests, incoming requests, notifications, and onClose", async () => {
  const fake = createFakeChild();
  const notifications = [];
  const closed = [];
  const conn = new AcpConnection(fake.child, "TestAgent", {
    onClose: (err) => closed.push(err),
  });
  conn.onNotification = (method, params) =>
    notifications.push([method, params]);
  conn.onRequest = async (method, params) => {
    if (method === "ok") return { echoed: params.v };
    throw new Error("boom");
  };

  // Timeout-free request (timeoutMs: null) resolves cleanly.
  const pending = conn.request("session/prompt", { x: 1 }, null);
  expect(conn.pendingCount).toBe(1);
  await vi.waitFor(() => expect(fake.sent).toHaveLength(1));
  fake.sendFromAgent({
    id: fake.sent[0].id,
    jsonrpc: "2.0",
    result: { ok: 1 },
  });
  expect(await pending).toEqual({ ok: 1 });
  expect(conn.pendingCount).toBe(0);

  // Notifications dispatch.
  fake.sendFromAgent({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "s1" },
  });
  await vi.waitFor(() =>
    expect(notifications).toEqual([["session/update", { sessionId: "s1" }]]),
  );

  // Incoming requests answer or return -32603 errors.
  fake.sendFromAgent({
    id: 99,
    jsonrpc: "2.0",
    method: "ok",
    params: { v: 2 },
  });
  fake.sendFromAgent({ id: 100, jsonrpc: "2.0", method: "fail", params: {} });
  await vi.waitFor(() => expect(fake.sent).toHaveLength(3));
  expect(fake.sent[1]).toEqual({
    id: 99,
    jsonrpc: "2.0",
    result: { echoed: 2 },
  });
  expect(fake.sent[2]).toEqual({
    error: { code: -32603, message: "boom" },
    id: 100,
    jsonrpc: "2.0",
  });

  // Closing rejects in-flight requests and triggers onClose once.
  const inflight = conn.request("slow", {}, null);
  await conn.close();
  await expect(inflight).rejects.toThrow(/closed/i);
  expect(closed).toHaveLength(1);
});

test("AcpConnection handles stdin errors and stderr exit messages", async () => {
  const fake = createFakeChild();
  const closed = [];
  const conn = new AcpConnection(fake.child, "TestAgent", {
    onClose: (err) => closed.push(err),
  });
  fake.child.stderr.write("fatal stderr detail");
  const req = conn.request("ping", {}, null);
  fake.child.emit("close", 2);
  await expect(req).rejects.toThrow(/fatal stderr detail/);
  expect(closed).toHaveLength(1);
});
