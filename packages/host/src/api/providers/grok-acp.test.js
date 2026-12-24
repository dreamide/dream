import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { AcpConnection } from "./acp-connection.js";
import { fetchGrokAcpModels } from "./grok-acp.js";

const createFakeGrokConnection = (onClientMessage) => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = vi.fn(() => {
    queueMicrotask(() => child.emit("close", 0));
  });

  const sendFromAgent = (msg) => child.stdout.write(`${JSON.stringify(msg)}\n`);

  let buf = "";
  child.stdin.on("data", (chunk) => {
    buf += chunk.toString();
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      onClientMessage(JSON.parse(line), sendFromAgent, child);
    }
  });

  const connection = new AcpConnection(child, "Grok");
  return { child, connection, sendFromAgent };
};

const fallbackModels = [
  { modelId: "grok-4.6", name: "Grok 4.6" },
  { modelId: "grok-4.5", name: "Grok 4.5" },
];

const fullModels = [
  { modelId: "grok-4.7", name: "Grok 4.7" },
  { modelId: "grok-4.7-build-fast", name: "Grok 4.7 Fast" },
  ...fallbackModels,
];

describe("fetchGrokAcpModels", () => {
  it("waits for _x.ai/models/update after authenticate when initialize returns fallback models", async () => {
    const { connection } = createFakeGrokConnection((msg, send) => {
      if (msg.method === "initialize") {
        send({
          id: msg.id,
          jsonrpc: "2.0",
          result: {
            authMethods: [{ id: "cached_token" }, { id: "grok.com" }],
            _meta: {
              defaultAuthMethodId: "cached_token",
              modelState: { availableModels: fallbackModels },
            },
          },
        });
      } else if (msg.method === "authenticate") {
        send({ id: msg.id, jsonrpc: "2.0", result: {} });
        setTimeout(() => {
          send({
            jsonrpc: "2.0",
            method: "_x.ai/mcp/servers_updated",
            params: { mcpServers: [] },
          });
          send({
            jsonrpc: "2.0",
            method: "_x.ai/models/update",
            params: { availableModels: [] },
          });
          send({
            jsonrpc: "2.0",
            method: "_x.ai/models/update",
            params: { availableModels: fullModels },
          });
        }, 10);
      }
    });

    const models = await fetchGrokAcpModels(connection, {
      updateTimeoutMs: 500,
    });
    expect(models).toEqual(fullModels);
    await connection.close();
  });

  it("captures _x.ai/models/update emitted before authenticate completes", async () => {
    const { connection } = createFakeGrokConnection((msg, send) => {
      if (msg.method === "initialize") {
        send({
          jsonrpc: "2.0",
          method: "_x.ai/models/update",
          params: { availableModels: fullModels },
        });
        send({
          id: msg.id,
          jsonrpc: "2.0",
          result: {
            authMethods: [{ id: "cached_token" }],
            _meta: {
              defaultAuthMethodId: "cached_token",
              modelState: { availableModels: fallbackModels },
            },
          },
        });
      } else if (msg.method === "authenticate") {
        send({ id: msg.id, jsonrpc: "2.0", result: {} });
      }
    });

    const models = await fetchGrokAcpModels(connection, {
      updateTimeoutMs: 500,
    });
    expect(models).toEqual(fullModels);
    await connection.close();
  });

  it("returns initialize models immediately for xai.api_key sessions without waiting", async () => {
    const { connection } = createFakeGrokConnection((msg, send) => {
      if (msg.method === "initialize") {
        send({
          id: msg.id,
          jsonrpc: "2.0",
          result: {
            authMethods: [{ id: "xai.api_key" }, { id: "grok.com" }],
            _meta: {
              defaultAuthMethodId: "xai.api_key",
              modelState: { availableModels: fullModels },
            },
          },
        });
      } else if (msg.method === "authenticate") {
        send({ id: msg.id, jsonrpc: "2.0", result: {} });
      }
    });

    const startedAt = Date.now();
    const models = await fetchGrokAcpModels(connection, {
      updateTimeoutMs: 5_000,
    });
    expect(models).toEqual(fullModels);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    await connection.close();
  });

  it("falls back to initialize models if no _x.ai/models/update arrives before timeout", async () => {
    const { connection } = createFakeGrokConnection((msg, send) => {
      if (msg.method === "initialize") {
        send({
          id: msg.id,
          jsonrpc: "2.0",
          result: {
            authMethods: [{ id: "cached_token" }],
            _meta: {
              defaultAuthMethodId: "cached_token",
              modelState: { availableModels: fullModels },
            },
          },
        });
      } else if (msg.method === "authenticate") {
        send({ id: msg.id, jsonrpc: "2.0", result: {} });
      }
    });

    const models = await fetchGrokAcpModels(connection, {
      updateTimeoutMs: 25,
    });
    expect(models).toEqual(fullModels);
    await connection.close();
  });

  it("stops waiting immediately if the connection closes before an update arrives", async () => {
    const { connection } = createFakeGrokConnection((msg, send, child) => {
      if (msg.method === "initialize") {
        send({
          id: msg.id,
          jsonrpc: "2.0",
          result: {
            authMethods: [{ id: "cached_token" }],
            _meta: {
              defaultAuthMethodId: "cached_token",
              modelState: { availableModels: fallbackModels },
            },
          },
        });
      } else if (msg.method === "authenticate") {
        send({ id: msg.id, jsonrpc: "2.0", result: {} });
        setTimeout(() => child.emit("close", 0), 10);
      }
    });

    const startedAt = Date.now();
    const models = await fetchGrokAcpModels(connection, {
      updateTimeoutMs: 5_000,
    });
    expect(models).toEqual(fallbackModels);
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it("rejects when Grok Build is not authenticated instead of returning fallback models", async () => {
    const { connection } = createFakeGrokConnection((msg, send) => {
      if (msg.method === "initialize") {
        send({
          id: msg.id,
          jsonrpc: "2.0",
          result: {
            authMethods: [{ id: "grok.com" }],
            _meta: {
              defaultAuthMethodId: "grok.com",
              modelState: { availableModels: fallbackModels },
            },
          },
        });
      }
    });

    await expect(
      fetchGrokAcpModels(connection, { updateTimeoutMs: 500 }),
    ).rejects.toThrow(/not authenticated/i);
    await connection.close();
  });

  it("restores existing onNotification and onClose handlers", async () => {
    const seenNotifications = [];
    const seenClose = [];
    const originalNotification = (method, params) =>
      seenNotifications.push([method, params]);
    const originalClose = (error) => seenClose.push(error);

    const { connection } = createFakeGrokConnection((msg, send) => {
      if (msg.method === "initialize") {
        send({
          id: msg.id,
          jsonrpc: "2.0",
          result: {
            authMethods: [{ id: "cached_token" }],
            _meta: {
              defaultAuthMethodId: "cached_token",
              modelState: { availableModels: fallbackModels },
            },
          },
        });
      } else if (msg.method === "authenticate") {
        send({ id: msg.id, jsonrpc: "2.0", result: {} });
        send({
          jsonrpc: "2.0",
          method: "_x.ai/models/update",
          params: { availableModels: fullModels },
        });
      }
    });
    connection.onNotification = originalNotification;
    connection.onClose = originalClose;

    await fetchGrokAcpModels(connection, { updateTimeoutMs: 500 });
    expect(connection.onNotification).toBe(originalNotification);
    expect(connection.onClose).toBe(originalClose);
    expect(seenNotifications).toEqual([
      ["_x.ai/models/update", { availableModels: fullModels }],
    ]);

    await connection.close();
    expect(seenClose).toHaveLength(1);
  });
});
