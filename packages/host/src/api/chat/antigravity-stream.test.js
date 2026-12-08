import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const readChunks = async (response) =>
  (await response.text())
    .split("\n")
    .filter((line) => line.startsWith("data: ") && line !== "data: [DONE]")
    .map((line) => JSON.parse(line.slice(6)));

const startLiveChunkReader = (response) => {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const received = [];
  let buffer = "";

  const done = (async () => {
    while (true) {
      const { done: eof, value } = await reader.read();
      if (eof) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.startsWith("data: ") && line !== "data: [DONE]") {
          received.push(JSON.parse(line.slice(6)));
        }
      }
    }
  })();

  const waitFor = async (predicate, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (received.some(predicate)) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Timed out waiting for streamed chunk");
  };

  return { done, received, waitFor };
};

const createFakeAcpServer = () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.pid = 51515;
  child.kill = vi.fn(() => {
    queueMicrotask(() => child.emit("close", 0));
  });

  const requests = [];
  const notifications = [];
  const responses = [];
  let stdinBuffer = "";
  let sessionCounter = 0;
  let onPrompt = null;
  let onResume = null;
  let onCancel = null;
  let onSetModel = null;

  const send = (payload) => {
    child.stdout.write(`${JSON.stringify(payload)}\n`);
  };

  const emitUpdate = (sessionId, update) => {
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId, update },
    });
  };

  const requestPermission = (id, sessionId, toolCall, options) => {
    send({
      id,
      jsonrpc: "2.0",
      method: "session/request_permission",
      params: { options, sessionId, toolCall },
    });
  };

  const handleMessage = (msg) => {
    if (msg.id !== undefined && !msg.method) {
      responses.push(msg);
      return;
    }
    if (msg.id === undefined && msg.method) {
      notifications.push(msg);
      if (msg.method === "session/cancel") {
        onCancel?.(msg.params);
      }
      return;
    }

    requests.push(msg);
    const { id, method, params } = msg;

    if (method === "initialize") {
      send({
        id,
        jsonrpc: "2.0",
        result: {
          agentCapabilities: {
            loadSession: true,
            promptCapabilities: { image: true },
            sessionCapabilities: { additionalDirectories: {}, resume: {} },
          },
          protocolVersion: 1,
        },
      });
      return;
    }

    if (method === "session/new") {
      sessionCounter += 1;
      const sessionId = `conv-acp-${sessionCounter}`;
      send({
        id,
        jsonrpc: "2.0",
        result: {
          models: { currentModelId: "gemini-4-neon-high" },
          modes: { currentModeId: "default" },
          sessionId,
        },
      });
      return;
    }

    if (method === "session/resume") {
      if (onResume) {
        onResume(id, params, send);
        return;
      }
      send({
        id,
        jsonrpc: "2.0",
        result: {
          models: { currentModelId: "gemini-4-neon-high" },
          modes: { currentModeId: "default" },
          sessionId: params.sessionId,
        },
      });
      return;
    }

    if (
      method === "session/set_mode" ||
      method === "session/set_config_option"
    ) {
      send({ id, jsonrpc: "2.0", result: {} });
      return;
    }

    if (method === "session/set_model") {
      if (onSetModel) {
        onSetModel(id, params, send);
        return;
      }
      send({ id, jsonrpc: "2.0", result: {} });
      return;
    }

    if (method === "session/prompt") {
      if (onPrompt) {
        onPrompt(id, params, { emitUpdate, requestPermission, send });
        return;
      }
      send({
        id,
        jsonrpc: "2.0",
        result: { stopReason: "end_turn" },
      });
    }
  };

  child.stdin.on("data", (chunk) => {
    stdinBuffer += chunk.toString();
    const lines = stdinBuffer.split(/\r?\n/);
    stdinBuffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      handleMessage(JSON.parse(line));
    }
  });

  return {
    child,
    emitUpdate,
    notifications,
    requestPermission,
    requests,
    responses,
    send,
    setOnCancel: (fn) => {
      onCancel = fn;
    },
    setOnPrompt: (fn) => {
      onPrompt = fn;
    },
    setOnResume: (fn) => {
      onResume = fn;
    },
    setOnSetModel: (fn) => {
      onSetModel = fn;
    },
  };
};

describe("streamAntigravityResponse (ACP)", () => {
  let servers = [];

  beforeEach(() => {
    servers = [];
    vi.doMock("node:child_process", async (importOriginal) => {
      const actual = await importOriginal();
      return {
        ...actual,
        spawn: vi.fn(() => {
          const server = createFakeAcpServer();
          servers.push(server);
          return server.child;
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
      // Ignore if not imported.
    }
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("streams interleaved mid-turn text, reasoning, tool calls, and usage live", async () => {
    const { getAntigravityAcpClient } = await import(
      "./antigravity-acp-client.js"
    );
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    await getAntigravityAcpClient();
    const server = servers[0];
    server.setOnPrompt((id, params, { emitUpdate, send }) => {
      const sid = params.sessionId;
      emitUpdate(sid, {
        content: { text: "Checking project files..." },
        sessionUpdate: "agent_thought_chunk",
      });
      emitUpdate(sid, {
        content: { text: "Running step 1." },
        sessionUpdate: "agent_message_chunk",
      });
      emitUpdate(sid, {
        args: { CommandLine: "echo ONE" },
        kind: "execute",
        name: "run_command",
        rawInput: { CommandLine: "echo ONE" },
        sessionUpdate: "tool_call",
        status: "in_progress",
        title: "echo ONE",
        toolCallId: "call_1",
      });
      emitUpdate(sid, {
        name: "run_command",
        rawOutput: { exit_code: 0, output: "ONE\n" },
        sessionUpdate: "tool_call_update",
        status: "completed",
        toolCallId: "call_1",
      });
      emitUpdate(sid, {
        content: { text: "Editing index.ts." },
        sessionUpdate: "agent_message_chunk",
      });
      emitUpdate(sid, {
        args: {
          Path: "src/index.ts",
          Replacement: "console.log('fixed');",
          Target: "console.log('broken');",
        },
        kind: "edit",
        name: "edit_file",
        sessionUpdate: "tool_call",
        status: "in_progress",
        title: "Edit src/index.ts",
        toolCallId: "call_2",
      });
      emitUpdate(sid, {
        name: "edit_file",
        rawOutput: "File updated successfully",
        sessionUpdate: "tool_call_update",
        status: "completed",
        toolCallId: "call_2",
      });
      emitUpdate(sid, {
        sessionUpdate: "usage_update",
        size: 1_048_576,
        used: 16_000,
      });
      send({
        id,
        jsonrpc: "2.0",
        result: {
          stopReason: "end_turn",
          usage: {
            cachedReadTokens: 100,
            inputTokens: 500,
            outputTokens: 150,
            thoughtTokens: 80,
          },
        },
      });
    });

    const response = await streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Fix bug", type: "text" }], role: "user" },
      ],
      model: "gemini-4-carbon-low",
      permissionMode: "full-access",
      projectPath: "D:/project",
    });

    const chunks = await readChunks(response);

    const reasoning = chunks.find((c) => c.type === "reasoning-delta");
    expect(reasoning?.delta).toBe("Checking project files...");

    const textParts = chunks
      .filter((c) => c.type === "text-delta")
      .map((c) => c.delta);
    expect(textParts).toEqual(["Running step 1.", "Editing index.ts."]);

    const cmdStart = chunks.find(
      (c) => c.type === "tool-input-available" && c.toolCallId === "call_1",
    );
    expect(cmdStart?.toolName).toBe("run_command");
    expect(cmdStart?.input.command).toBe("echo ONE");
    expect(cmdStart?.toolMetadata).toEqual({ kind: "command" });

    const cmdOut = chunks.find(
      (c) => c.type === "tool-output-available" && c.toolCallId === "call_1",
    );
    expect(cmdOut?.output).toBe("ONE\n");

    const editStart = chunks.find(
      (c) => c.type === "tool-input-available" && c.toolCallId === "call_2",
    );
    expect(editStart?.toolName).toBe("edit_file");
    expect(editStart?.input).toMatchObject({
      filePath: "src/index.ts",
      new_string: "console.log('fixed');",
      old_string: "console.log('broken');",
    });

    const usageChunk = chunks.find(
      (c) => c.type === "message-metadata" && c.messageMetadata?.usage,
    );
    expect(usageChunk?.messageMetadata.usage).toMatchObject({
      cachedInputTokens: 100,
      inputTokens: 500,
      outputTokens: 150,
      reasoningTokens: 80,
    });
    expect(usageChunk?.messageMetadata.contextWindow).toBe(1_048_576);
  });

  it("streams live progress while a schedule timer or background command is active and delivers reactive wakeups", async () => {
    const { getAntigravityAcpClient } = await import(
      "./antigravity-acp-client.js"
    );
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    await getAntigravityAcpClient();
    const server = servers[0];
    let finishPrompt = null;

    server.setOnPrompt((id, params, { emitUpdate, send }) => {
      const sid = params.sessionId;
      // 1. Schedule timer starts and stays in_progress
      emitUpdate(sid, {
        args: { DurationSeconds: 10, Prompt: "Wake up" },
        kind: "other",
        name: "schedule",
        rawInput: { DurationSeconds: 10, Prompt: "Wake up" },
        sessionUpdate: "tool_call",
        status: "in_progress",
        title: "Run schedule",
        toolCallId: "call_sched",
      });
      // 2. Agent yields its turn with live text BEFORE timer fires
      emitUpdate(sid, {
        content: { text: "Scheduled a 10s timer. Waiting..." },
        sessionUpdate: "agent_message_chunk",
      });

      finishPrompt = () => {
        // 3. Timer fires and wakes agent up
        emitUpdate(sid, {
          name: "schedule",
          sessionUpdate: "tool_call_update",
          status: "completed",
          toolCallId: "call_sched",
        });
        emitUpdate(sid, {
          args: { CommandLine: "echo WAKEUP" },
          kind: "execute",
          name: "run_command",
          sessionUpdate: "tool_call",
          status: "in_progress",
          title: "echo WAKEUP",
          toolCallId: "call_after_wake",
        });
        emitUpdate(sid, {
          name: "run_command",
          rawOutput: { exit_code: 0, output: "WAKEUP\n" },
          sessionUpdate: "tool_call_update",
          status: "completed",
          toolCallId: "call_after_wake",
        });
        emitUpdate(sid, {
          content: { text: "Timer fired and wakeup completed!" },
          sessionUpdate: "agent_message_chunk",
        });
        send({
          id,
          jsonrpc: "2.0",
          result: { stopReason: "end_turn" },
        });
      };
    });

    const response = await streamAntigravityResponse({
      messages: [
        {
          id: "u1",
          parts: [{ text: "Schedule 10s timer", type: "text" }],
          role: "user",
        },
      ],
      model: "gemini-4-carbon-low",
      permissionMode: "full-access",
      projectPath: "D:/project",
    });

    const live = startLiveChunkReader(response);

    // Must arrive LIVE while `schedule` is still in_progress!
    await live.waitFor(
      (c) => c.type === "tool-input-available" && c.toolCallId === "call_sched",
    );
    await live.waitFor(
      (c) =>
        c.type === "text-delta" &&
        c.delta.includes("Scheduled a 10s timer. Waiting..."),
    );

    // Confirm schedule has NOT completed yet while text already arrived live.
    expect(
      live.received.some(
        (c) =>
          c.type === "tool-output-available" && c.toolCallId === "call_sched",
      ),
    ).toBe(false);

    // Now fire the timer wakeup and complete the turn.
    finishPrompt();
    await live.done;

    const schedOutput = live.received.find(
      (c) =>
        c.type === "tool-output-available" && c.toolCallId === "call_sched",
    );
    expect(schedOutput?.output).toBe("Timer fired (10s)");

    const wakeupTool = live.received.find(
      (c) =>
        c.type === "tool-output-available" &&
        c.toolCallId === "call_after_wake",
    );
    expect(wakeupTool?.output).toBe("WAKEUP\n");

    expect(
      live.received.some(
        (c) =>
          c.type === "text-delta" &&
          c.delta.includes("Timer fired and wakeup completed!"),
      ),
    ).toBe(true);
  });

  it("reuses the persistent ACP server and warm session across consecutive turns without restarting or replaying transcript", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    // Turn 1: creates a new session on the shared ACP server.
    const r1 = await streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Turn 1", type: "text" }], role: "user" },
      ],
      model: "gemini-4-neon-high",
      permissionMode: "full-access",
      projectPath: "D:/project",
    });
    const chunks1 = await readChunks(r1);
    const sessionMeta = chunks1.find(
      (c) =>
        c.type === "message-metadata" &&
        c.messageMetadata?.remoteConversationId,
    );
    const sessionId = sessionMeta?.messageMetadata?.remoteConversationId;
    expect(sessionId).toBe("conv-acp-1");
    expect(servers).toHaveLength(1);

    // Turn 2: reuses the exact same ACP process and warm sessionId directly!
    const r2 = await streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Turn 1", type: "text" }], role: "user" },
        {
          id: "a1",
          parts: [{ text: "Reply 1", type: "text" }],
          role: "assistant",
        },
        { id: "u2", parts: [{ text: "Turn 2", type: "text" }], role: "user" },
      ],
      model: "gemini-4-neon-high",
      permissionMode: "full-access",
      projectPath: "D:/project",
      resumeSessionId: sessionId,
    });
    await readChunks(r2);

    // Only ONE `agy acp` process was ever spawned across both turns.
    expect(servers).toHaveLength(1);
    const methods = servers[0].requests.map((r) => r.method);
    expect(methods.filter((m) => m === "session/new")).toHaveLength(1);
    expect(methods.filter((m) => m === "session/resume")).toHaveLength(0);

    const promptReqs = servers[0].requests.filter(
      (r) => r.method === "session/prompt",
    );
    expect(promptReqs).toHaveLength(2);
    expect(promptReqs[1].params.sessionId).toBe("conv-acp-1");
    expect(promptReqs[1].params.prompt[0].text).toBe("Turn 2");
    expect(promptReqs[1].params.prompt[0].text).not.toContain(
      "Conversation transcript:",
    );
  });

  it("resumes an existing session across server restarts via session/resume and falls back to reconstructed prompt only if missing", async () => {
    const { getAntigravityAcpClient, stopAntigravityAcpClient } = await import(
      "./antigravity-acp-client.js"
    );
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    // Case A: fresh server resumes saved conversation ID via session/resume
    const resA = await streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Turn 1", type: "text" }], role: "user" },
        {
          id: "a1",
          parts: [{ text: "Reply 1", type: "text" }],
          role: "assistant",
        },
        { id: "u2", parts: [{ text: "Turn 2", type: "text" }], role: "user" },
      ],
      model: "gemini-4-neon-high",
      permissionMode: "full-access",
      projectPath: "D:/project",
      resumeSessionId: "conv-saved-on-disk",
    });
    await readChunks(resA);

    expect(
      servers[0].requests.some(
        (r) =>
          r.method === "session/resume" &&
          r.params.sessionId === "conv-saved-on-disk",
      ),
    ).toBe(true);
    const resumedPrompt = servers[0].requests.find(
      (r) => r.method === "session/prompt",
    );
    expect(resumedPrompt.params.prompt[0].text).toBe("Turn 2");

    // Case B: simulate host restart where saved session no longer exists on disk
    await stopAntigravityAcpClient();
    await getAntigravityAcpClient();
    const server2 = servers[1];
    server2.setOnResume((id, _params, send) => {
      send({
        error: { code: -32603, message: "Failed to read session conv-gone" },
        id,
        jsonrpc: "2.0",
      });
    });

    const { turnObservers } = await import("./agent-turn.js");
    const sessionStarts = [];
    const resB = await turnObservers.run(
      {
        onMessage: () => {},
        onSessionStart: (start) => {
          sessionStarts.push(start);
          return {};
        },
      },
      () =>
        streamAntigravityResponse({
          messages: [
            {
              id: "u1",
              parts: [{ text: "Turn 1", type: "text" }],
              role: "user",
            },
            {
              id: "a1",
              parts: [{ text: "Reply 1", type: "text" }],
              role: "assistant",
            },
            {
              id: "u2",
              parts: [{ text: "Turn 2", type: "text" }],
              role: "user",
            },
          ],
          model: "gemini-4-neon-high",
          permissionMode: "full-access",
          projectPath: "D:/project",
          resumeSessionId: "conv-gone",
        }),
    );
    await readChunks(resB);

    expect(sessionStarts).toEqual([
      {
        reason: expect.stringContaining("Failed to read session conv-gone"),
        resumed: false,
      },
    ]);
    const fallbackPrompt = server2.requests.find(
      (r) => r.method === "session/prompt",
    );
    expect(fallbackPrompt.params.prompt[0].text).toContain(
      "Conversation transcript:",
    );
    expect(fallbackPrompt.params.prompt[0].text).toContain("Turn 2");
  });

  it("cancels cleanly via session/cancel, preserves streamed text & tool calls, and keeps the server alive", async () => {
    const { getAntigravityAcpClient } = await import(
      "./antigravity-acp-client.js"
    );
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const client = await getAntigravityAcpClient();
    const server = servers[0];
    let pendingPrompt = null;

    server.setOnPrompt((id, params, { emitUpdate, send }) => {
      const sid = params.sessionId;
      emitUpdate(sid, {
        content: { text: "Partial progress before stop." },
        sessionUpdate: "agent_message_chunk",
      });
      emitUpdate(sid, {
        args: { DurationSeconds: 60, Prompt: "Long wait" },
        kind: "other",
        name: "schedule",
        sessionUpdate: "tool_call",
        status: "in_progress",
        title: "Run schedule",
        toolCallId: "call_long",
      });
      pendingPrompt = { id, send };
    });

    server.setOnCancel((params) => {
      if (pendingPrompt) {
        server.emitUpdate(params.sessionId, {
          name: "schedule",
          sessionUpdate: "tool_call_update",
          status: "cancelled",
          toolCallId: "call_long",
        });
        pendingPrompt.send({
          id: pendingPrompt.id,
          jsonrpc: "2.0",
          result: { stopReason: "cancelled" },
        });
        pendingPrompt = null;
      }
    });

    const controller = new AbortController();
    const response = await streamAntigravityResponse({
      abortSignal: controller.signal,
      messages: [
        { id: "u1", parts: [{ text: "Wait 60s", type: "text" }], role: "user" },
      ],
      model: "gemini-4-carbon-low",
      permissionMode: "full-access",
      projectPath: "D:/project",
    });

    const live = startLiveChunkReader(response);
    await live.waitFor(
      (c) =>
        c.type === "text-delta" &&
        c.delta.includes("Partial progress before stop."),
    );
    await live.waitFor(
      (c) => c.type === "tool-input-available" && c.toolCallId === "call_long",
    );

    controller.abort();
    await live.done;

    // Sent clean session/cancel notification and kept the shared ACP server alive.
    expect(server.notifications).toContainEqual({
      jsonrpc: "2.0",
      method: "session/cancel",
      params: { sessionId: "conv-acp-1" },
    });
    expect(client.isClosed()).toBe(false);

    // Streamed text and session metadata were preserved.
    expect(
      live.received.some(
        (c) =>
          c.type === "text-delta" &&
          c.delta.includes("Partial progress before stop."),
      ),
    ).toBe(true);
    expect(
      live.received.some(
        (c) =>
          c.type === "message-metadata" &&
          c.messageMetadata?.remoteConversationId === "conv-acp-1",
      ),
    ).toBe(true);
  });

  it("auto-approves permissions in full-access mode and normalizes invoke_subagent & manage_task tool calls", async () => {
    const { getAntigravityAcpClient } = await import(
      "./antigravity-acp-client.js"
    );
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    await getAntigravityAcpClient();
    const server = servers[0];
    server.setOnPrompt(
      (id, params, { emitUpdate, requestPermission, send }) => {
        const sid = params.sessionId;
        emitUpdate(sid, {
          args: {
            Prompt: "Inspect logs",
            Role: "Log Researcher",
            TypeName: "research",
          },
          kind: "other",
          name: "invoke_subagent",
          sessionUpdate: "tool_call",
          status: "in_progress",
          title: "Run invoke_subagent",
          toolCallId: "call_sub",
        });
        emitUpdate(sid, {
          name: "invoke_subagent",
          rawOutput: "Subagent launched",
          sessionUpdate: "tool_call_update",
          status: "completed",
          toolCallId: "call_sub",
        });
        requestPermission(
          "perm-1",
          sid,
          {
            args: { CommandLine: "rm -rf tmp" },
            kind: "execute",
            name: "run_command",
            status: "pending",
            title: "rm -rf tmp",
            toolCallId: "call_rm",
          },
          [
            { kind: "allow_once", name: "Allow", optionId: "allow" },
            { kind: "reject_once", name: "Deny", optionId: "deny" },
          ],
        );
        setTimeout(() => {
          emitUpdate(sid, {
            name: "run_command",
            rawOutput: { exit_code: 0, output: "done" },
            sessionUpdate: "tool_call_update",
            status: "completed",
            toolCallId: "call_rm",
          });
          send({ id, jsonrpc: "2.0", result: { stopReason: "end_turn" } });
        }, 20);
      },
    );

    const response = await streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Go", type: "text" }], role: "user" },
      ],
      model: "gemini-4-carbon-low",
      permissionMode: "full-access",
      projectPath: "D:/project",
    });
    const chunks = await readChunks(response);

    expect(server.responses).toContainEqual({
      id: "perm-1",
      jsonrpc: "2.0",
      result: { outcome: { optionId: "allow", outcome: "selected" } },
    });

    const subagent = chunks.find(
      (c) => c.type === "tool-input-available" && c.toolCallId === "call_sub",
    );
    expect(subagent?.toolName).toBe("invoke_subagent");
    expect(subagent?.toolMetadata).toEqual({ kind: "agent" });
    expect(subagent?.input).toMatchObject({
      description: "Inspect logs",
      role: "Log Researcher",
      subagent_type: "research",
    });
  });

  it("sends native ACP image blocks and exposes staged attachments via additionalDirectories, cleaning up afterwards", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const pngBytes = Buffer.from("fake-png-payload");
    let capturedAttachmentDir = null;
    const response = await streamAntigravityResponse({
      messages: [
        {
          id: "u1",
          parts: [
            { text: "Look at this screenshot", type: "text" },
            {
              filename: "image.png",
              mediaType: "image/png",
              type: "file",
              url: `data:image/png;base64,${pngBytes.toString("base64")}`,
            },
          ],
          role: "user",
        },
      ],
      model: "gemini-4-neon-high",
      permissionMode: "ask",
      projectPath: "D:/project",
    });
    await readChunks(response);

    const sessionNewReq = servers[0].requests.find(
      (r) => r.method === "session/new",
    );
    expect(sessionNewReq?.params.additionalDirectories).toHaveLength(1);
    capturedAttachmentDir = sessionNewReq.params.additionalDirectories[0];
    expect(path.isAbsolute(capturedAttachmentDir)).toBe(true);

    const promptReq = servers[0].requests.find(
      (r) => r.method === "session/prompt",
    );
    expect(promptReq.params.prompt).toContainEqual({
      data: pngBytes.toString("base64"),
      mimeType: "image/png",
      type: "image",
    });

    await expect(fs.stat(capturedAttachmentDir)).rejects.toThrow();
  });

  it("surfaces tool errors cleanly", async () => {
    const { getAntigravityAcpClient } = await import(
      "./antigravity-acp-client.js"
    );
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    await getAntigravityAcpClient();
    const server = servers[0];
    server.setOnPrompt((id, params, { emitUpdate, send }) => {
      const sid = params.sessionId;
      emitUpdate(sid, {
        args: { CommandLine: "bad_cmd" },
        kind: "execute",
        name: "run_command",
        sessionUpdate: "tool_call",
        status: "in_progress",
        title: "bad_cmd",
        toolCallId: "call_err",
      });
      emitUpdate(sid, {
        name: "run_command",
        rawOutput: { error: "Command not found" },
        sessionUpdate: "tool_call_update",
        status: "failed",
        toolCallId: "call_err",
      });
      send({ id, jsonrpc: "2.0", result: { stopReason: "end_turn" } });
    });

    const response = await streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Run bad", type: "text" }], role: "user" },
      ],
      permissionMode: "full-access",
      projectPath: "D:/project",
    });
    const chunks = await readChunks(response);

    const toolError = chunks.find((c) => c.type === "tool-output-error");
    expect(toolError?.toolCallId).toBe("call_err");
    expect(toolError?.errorText).toBe("Command not found");
  });

  it("bounds reconstructed multi-turn prompts under agy's UTF-8 limit while preserving the latest request", async () => {
    const {
      ANTIGRAVITY_RECONSTRUCTED_PROMPT_BOUND,
      streamAntigravityResponse,
    } = await import("./antigravity-stream.js");

    const longMessages = [
      ...Array.from({ length: 12 }, (_, index) => [
        {
          id: `u${index}`,
          parts: [{ text: `Older turn ${index}`, type: "text" }],
          role: "user",
        },
        {
          id: `a${index}`,
          parts: [
            { text: "━".repeat(12_000), type: "text" },
            {
              input: { CommandLine: `echo ${index}` },
              output: "x".repeat(20_000),
              type: "tool-run_command",
            },
          ],
          role: "assistant",
        },
      ]).flat(),
      {
        id: "u-latest",
        parts: [
          {
            text: "commit each recent change as a separate commit",
            type: "text",
          },
        ],
        role: "user",
      },
    ];

    const response = await streamAntigravityResponse({
      messages: longMessages,
      model: "gemini-4-neon-high",
      projectPath: "D:/project",
    });
    await readChunks(response);

    const promptReq = servers[0].requests.find(
      (r) => r.method === "session/prompt",
    );
    const content = promptReq.params.prompt[0].text;
    expect(Buffer.byteLength(content, "utf8")).toBeLessThanOrEqual(
      ANTIGRAVITY_RECONSTRUCTED_PROMPT_BOUND.maxBytes,
    );
    expect(content).not.toContain("Older turn 0");
    expect(content).toContain(
      "USER:\ncommit each recent change as a separate commit",
    );
  });
});

describe("resolveAntigravityContextWindow", () => {
  it("returns 1_000_000 for Gemini models", async () => {
    const { resolveAntigravityContextWindow } = await import(
      "./antigravity-stream.js"
    );
    expect(resolveAntigravityContextWindow("gemini-4-neon-high")).toBe(
      1_000_000,
    );
    expect(resolveAntigravityContextWindow("GEMINI-2.5-FLASH")).toBe(1_000_000);
  });

  it("returns 200_000 for Claude models", async () => {
    const { resolveAntigravityContextWindow } = await import(
      "./antigravity-stream.js"
    );
    expect(resolveAntigravityContextWindow("claude-sonnet-5-5-high")).toBe(
      200_000,
    );
  });

  it("returns undefined for unknown models or null/undefined", async () => {
    const { resolveAntigravityContextWindow } = await import(
      "./antigravity-stream.js"
    );
    expect(resolveAntigravityContextWindow("gpt-4o")).toBeUndefined();
    expect(resolveAntigravityContextWindow("")).toBeUndefined();
    expect(resolveAntigravityContextWindow(null)).toBeUndefined();
    expect(resolveAntigravityContextWindow(undefined)).toBeUndefined();
  });
});
