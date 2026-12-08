import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const createFakeAcpChild = () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.pid = 42424;
  child.kill = vi.fn(() => {
    queueMicrotask(() => child.emit("close", 0));
  });

  const sent = [];
  let stdinBuffer = "";
  const requestHandlers = [];

  child.stdin.on("data", (chunk) => {
    stdinBuffer += chunk.toString();
    const lines = stdinBuffer.split(/\r?\n/);
    stdinBuffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const parsed = JSON.parse(line);
      sent.push(parsed);
      for (const handler of requestHandlers) {
        handler(parsed);
      }
    }
  });

  const writeJson = (msg) => {
    child.stdout.write(`${JSON.stringify(msg)}\n`);
  };

  requestHandlers.push((msg) => {
    if (msg.method === "initialize" && msg.id !== undefined) {
      writeJson({
        id: msg.id,
        jsonrpc: "2.0",
        result: {
          agentCapabilities: { loadSession: true },
          protocolVersion: 1,
        },
      });
    }
  });

  return {
    child,
    onSent: (handler) => requestHandlers.push(handler),
    sent,
    writeJson,
  };
};

describe("antigravity-acp-client", () => {
  let children = [];

  beforeEach(() => {
    children = [];
    vi.doMock("node:child_process", async (importOriginal) => {
      const actual = await importOriginal();
      return {
        ...actual,
        spawn: vi.fn((command, args, options) => {
          const fake = createFakeAcpChild();
          fake.spawnArgs = { args, command, options };
          children.push(fake);
          return fake.child;
        }),
      };
    });
    vi.doMock("../../process-tree.js", () => ({
      stopChildProcess: vi.fn(async (child) => {
        child.kill();
      }),
    }));
    vi.doMock("../providers/antigravity-cli.js", async (importOriginal) => {
      const actual = await importOriginal();
      return {
        ...actual,
        resolveAntigravityCliLaunch: vi.fn(async () => ({
          argsPrefix: [],
          command: "agy",
          shell: false,
        })),
      };
    });
  });

  afterEach(async () => {
    try {
      const mod = await import("./antigravity-acp-client.js");
      await mod.stopAntigravityAcpClient();
    } catch {
      // Ignore cleanup errors when module wasn't loaded.
    }
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("reuses one shared agy acp process across callers and multiplexes updates by sessionId", async () => {
    const { getAntigravityAcpClient } = await import(
      "./antigravity-acp-client.js"
    );

    const [c1, c2] = await Promise.all([
      getAntigravityAcpClient(),
      getAntigravityAcpClient(),
    ]);
    expect(c1).toBe(c2);
    expect(children).toHaveLength(1);
    expect(children[0].spawnArgs.args).toEqual(["acp"]);

    const s1Updates = [];
    const s2Updates = [];
    const unsub1 = c1.registerSession("sess-1", {
      onPermissionRequest: async () => ({
        outcome: { optionId: "allow-1", outcome: "selected" },
      }),
      onUpdate: (params) => s1Updates.push(params.update),
    });
    const unsub2 = c1.registerSession("sess-2", {
      onPermissionRequest: async () => ({
        outcome: { optionId: "allow-2", outcome: "selected" },
      }),
      onUpdate: (params) => s2Updates.push(params.update),
    });

    children[0].writeJson({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess-1",
        update: {
          content: { text: "hello 1" },
          sessionUpdate: "agent_message_chunk",
        },
      },
    });
    children[0].writeJson({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "sess-2",
        update: {
          content: { text: "hello 2" },
          sessionUpdate: "agent_message_chunk",
        },
      },
    });
    children[0].writeJson({
      id: "perm-2",
      jsonrpc: "2.0",
      method: "session/request_permission",
      params: { options: [], sessionId: "sess-2", toolCall: {} },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(s1Updates).toEqual([
      { content: { text: "hello 1" }, sessionUpdate: "agent_message_chunk" },
    ]);
    expect(s2Updates).toEqual([
      { content: { text: "hello 2" }, sessionUpdate: "agent_message_chunk" },
    ]);
    expect(children[0].sent).toContainEqual({
      id: "perm-2",
      jsonrpc: "2.0",
      result: { outcome: { optionId: "allow-2", outcome: "selected" } },
    });

    unsub1();
    unsub2();
  });

  it("only stops on idle when no sessions are active and restarts after unexpected exit", async () => {
    const { getAntigravityAcpClient, stopIdleAntigravityAcpClient } =
      await import("./antigravity-acp-client.js");

    const client = await getAntigravityAcpClient();
    const unsub = client.registerSession("sess-active", {
      onUpdate: () => {},
    });

    expect(await stopIdleAntigravityAcpClient()).toBe(false);
    expect(client.isClosed()).toBe(false);

    unsub();
    expect(await stopIdleAntigravityAcpClient()).toBe(true);
    expect(client.isClosed()).toBe(true);

    // Next call boots a fresh server on demand.
    const fresh = await getAntigravityAcpClient();
    expect(fresh).not.toBe(client);
    expect(children).toHaveLength(2);

    // Unexpected crash clears sharedClient so the next call recovers cleanly.
    children[1].child.emit("close", 1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fresh.isClosed()).toBe(true);

    const recovered = await getAntigravityAcpClient();
    expect(recovered).not.toBe(fresh);
    expect(children).toHaveLength(3);
  });
});
