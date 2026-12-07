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

describe("streamAntigravityResponse", () => {
  let fakeChild;
  let spawnCalls = [];

  beforeEach(async () => {
    spawnCalls = [];
    fakeChild = new EventEmitter();
    fakeChild.stdout = new PassThrough();
    fakeChild.stderr = new PassThrough();
    fakeChild.kill = vi.fn();

    vi.doMock("node:child_process", async (importOriginal) => {
      const actual = await importOriginal();
      return {
        ...actual,
        spawn: (command, args, options) => {
          spawnCalls.push({ args, command, options });
          return fakeChild;
        },
      };
    });

    vi.doMock("../providers/antigravity-cli.js", async (importOriginal) => {
      const actual = await importOriginal();
      return {
        ...actual,
        getAntigravityCliSpawnErrorMessage: (err) =>
          err?.message || "spawn error",
        resolveAntigravityCliLaunch: vi.fn(async () => ({
          argsPrefix: [],
          command: "agy",
          shell: false,
        })),
      };
    });
  });

  afterEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
  });

  it("translates stream-json events to turn chunks", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const responsePromise = streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Fix bug", type: "text" }], role: "user" },
      ],
      model: "gemini-3.8-flash",
      permissionMode: "full-access",
      projectPath: "D:/project",
      reasoningEffort: "high",
    });

    // Feed events after microtask
    await new Promise((resolve) => setTimeout(resolve, 10));

    // 1. init event
    fakeChild.stdout.write(
      `${JSON.stringify({
        conversation_id: "conv-123",
        event: "init",
      })}\n`,
    );

    // 2. agent_response with reasoning and text
    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "conv-123",
          state: "ACTIVE",
          step_index: 0,
          step_type: "agent_response",
          thought_delta: "Thinking about file changes...",
        },
      })}\n`,
    );

    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "conv-123",
          state: "ACTIVE",
          step_index: 0,
          step_type: "agent_response",
          text_delta: "I will edit the file.",
        },
      })}\n`,
    );

    // 3. tool call
    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "conv-123",
          state: "ACTIVE",
          step_index: 1,
          step_type: "tool",
          tool_info: {
            parameters: {
              Path: "src/index.ts",
              Replacement: "console.log('fixed');",
              Target: "console.log('broken');",
            },
            tool_name: "edit_file",
          },
        },
      })}\n`,
    );

    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "conv-123",
          state: "DONE",
          step_index: 1,
          step_type: "tool",
          tool_info: {
            output: "File updated successfully",
            tool_name: "edit_file",
          },
        },
      })}\n`,
    );

    // 4. result event with usage
    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "result",
        result: {
          conversation_id: "conv-123",
          status: "SUCCESS",
          usage: {
            cache_read_tokens: 100,
            input_tokens: 500,
            output_tokens: 150,
            thinking_tokens: 80,
          },
        },
      })}\n`,
    );

    fakeChild.emit("close", 0);

    const response = await responsePromise;
    const chunks = await readChunks(response);

    // Assert spawned CLI arguments
    expect(spawnCalls.length).toBe(1);
    const { args } = spawnCalls[0];
    expect(args).toContain("--output-format");
    expect(args).toContain("stream-json");
    expect(args).toContain("--dangerously-skip-permissions");
    expect(args).toContain("--model");
    expect(args).toContain("gemini-3.8-flash");
    expect(args).toContain("--effort");
    expect(args).toContain("high");
    expect(args).toContain("-p");

    // Assert turn chunks
    const reasoning = chunks.find((c) => c.type === "reasoning-delta");
    expect(reasoning?.delta).toBe("Thinking about file changes...");

    const text = chunks.find((c) => c.type === "text-delta");
    expect(text?.delta).toBe("I will edit the file.");

    const toolStart = chunks.find((c) => c.type === "tool-input-available");
    expect(toolStart).toBeDefined();
    expect(toolStart.toolName).toBe("edit_file");
    expect(toolStart.input.filePath).toBe("src/index.ts");
    expect(toolStart.input.old_string).toBe("console.log('broken');");
    expect(toolStart.input.new_string).toBe("console.log('fixed');");

    const toolOutput = chunks.find((c) => c.type === "tool-output-available");
    expect(toolOutput?.output).toBe("File updated successfully");

    const metadataChunk = chunks.find(
      (c) => c.type === "message-metadata" && c.messageMetadata?.usage,
    );
    expect(metadataChunk).toBeDefined();
    expect(metadataChunk.messageMetadata.usage.inputTokens).toBe(500);
    expect(metadataChunk.messageMetadata.usage.outputTokens).toBe(150);
  });

  it("handles tool errors properly", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const responsePromise = streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Run test", type: "text" }], role: "user" },
      ],
      permissionMode: "ask",
      projectPath: "D:/project",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "step_update",
        step_update: {
          state: "ACTIVE",
          step_index: 1,
          step_type: "tool",
          tool_info: {
            parameters: { command: "invalid_command" },
            tool_name: "run_command",
          },
        },
      })}\n`,
    );

    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "step_update",
        step_update: {
          state: "ERROR",
          step_index: 1,
          step_type: "tool",
          tool_info: {
            error: "Command not found",
            tool_name: "run_command",
          },
        },
      })}\n`,
    );

    fakeChild.emit("close", 0);

    const response = await responsePromise;
    const chunks = await readChunks(response);

    const toolError = chunks.find((c) => c.type === "tool-output-error");
    expect(toolError).toBeDefined();
    expect(toolError.errorText).toBe("Command not found");
  });

  it("completes a tool that reports no output without inventing one", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const responsePromise = streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Search", type: "text" }], role: "user" },
      ],
      permissionMode: "full-access",
      projectPath: "D:/project",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "step_update",
        step_update: {
          state: "DONE",
          step_index: 1,
          step_type: "tool",
          tool_info: {
            parameters: { query: "vitest config" },
            tool_name: "search_web",
          },
        },
      })}\n`,
    );

    fakeChild.emit("close", 0);

    const response = await responsePromise;
    const chunks = await readChunks(response);

    const toolOutput = chunks.find((c) => c.type === "tool-output-available");
    expect(toolOutput).toBeDefined();
    expect(toolOutput.output).toBeNull();
  });

  it("handles CLI exit errors cleanly", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const responsePromise = streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Hello", type: "text" }], role: "user" },
      ],
      projectPath: "D:/project",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    fakeChild.stderr.write("User authentication required. Run agy login.\n");
    fakeChild.emit("close", 1);

    const response = await responsePromise;
    const chunks = await readChunks(response);

    const errorChunk = chunks.find((c) => c.type === "error");
    expect(errorChunk).toBeDefined();
    expect(errorChunk.errorText).toContain("User authentication required");
  });

  it("handles session resumption with --conversation", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const responsePromise = streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Turn 1", type: "text" }], role: "user" },
        {
          id: "a1",
          parts: [{ text: "Response 1", type: "text" }],
          role: "assistant",
        },
        { id: "u2", parts: [{ text: "Turn 2", type: "text" }], role: "user" },
      ],
      model: "gemini-3.8-flash-low",
      projectPath: "D:/project",
      resumeSessionId: "conv-existing-456",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    fakeChild.emit("close", 0);

    await responsePromise;

    expect(spawnCalls.length).toBe(1);
    const { args } = spawnCalls[0];
    expect(args).toContain("--conversation");
    expect(args).toContain("conv-existing-456");
    // Verify only the latest user message is passed
    const pIndex = args.indexOf("-p");
    expect(args[pIndex + 1]).toBe("Turn 2");
    expect(args[pIndex + 1]).not.toContain("Response 1");
    expect(args[pIndex + 1]).not.toContain("USER:");
  });

  it("describes an attachment by the shared rules, with its text contents", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const responsePromise = streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Turn 1", type: "text" }], role: "user" },
        {
          id: "a1",
          parts: [{ text: "Response 1", type: "text" }],
          role: "assistant",
        },
        {
          id: "u2",
          parts: [
            { text: "Read this", type: "text" },
            {
              filename: "notes.txt",
              mediaType: "text/plain",
              type: "file",
              url: `data:text/plain;base64,${Buffer.from("hello notes").toString("base64")}`,
            },
          ],
          role: "user",
        },
      ],
      model: "gemini-3.8-flash-low",
      projectPath: "D:/project",
      resumeSessionId: "conv-existing-456",
    });

    while (spawnCalls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fakeChild.emit("close", 0);
    const response = await responsePromise;
    await readChunks(response);

    const { args } = spawnCalls[0];
    const prompt = args[args.indexOf("-p") + 1];
    expect(prompt).toContain(
      "Read this\n\n[Attached file: notes.txt (text/plain)]",
    );
    expect(prompt).toContain("hello notes");
    expect(prompt).toContain("Current turn attachments:");
    expect(prompt).not.toContain("[File notes.txt]");
  });

  it("writes image attachments to a temporary directory, exposes it via --add-dir, and cleans up after exit", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const pngBytes = Buffer.from("fake-png-payload");
    const responsePromise = streamAntigravityResponse({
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

    while (spawnCalls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const { args } = spawnCalls[0];
    const addDirIndex = args.indexOf("--add-dir");
    expect(addDirIndex).toBeGreaterThan(-1);
    const attachmentDir = args[addDirIndex + 1];
    const attachmentFile = path.join(attachmentDir, "1-image.png");
    expect(await fs.readFile(attachmentFile)).toEqual(pngBytes);

    const prompt = args[args.indexOf("-p") + 1];
    expect(prompt).toContain("[Attached image: image.png (image/png)]");
    expect(prompt).toContain("Current turn attachments:");
    expect(prompt).toContain(`- image.png (image/png): ${attachmentFile}`);

    fakeChild.emit("close", 0);
    const response = await responsePromise;
    await readChunks(response);

    await expect(fs.stat(attachmentDir)).rejects.toThrow();
  });

  it("omits --effort flag when model has built-in effort or does not support effort", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const responsePromise = streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Fix bug", type: "text" }], role: "user" },
      ],
      model: "gemini-3.8-flash-low",
      projectPath: "D:/project",
      reasoningEffort: "medium",
    });

    while (spawnCalls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fakeChild.emit("close", 0);
    const response = await responsePromise;
    await readChunks(response);

    expect(spawnCalls.length).toBe(1);
    const { args } = spawnCalls[0];
    expect(args).toContain("--model");
    expect(args).toContain("gemini-3.8-flash-low");
    expect(args).not.toContain("--effort");
  });

  it("pipes prompt to stdin with --input-format stream-json when launch requires shell or prompt is large", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    let writtenStdin = "";
    fakeChild.stdin = new PassThrough();
    fakeChild.stdin.on("data", (d) => {
      writtenStdin += d.toString();
    });

    const largePrompt = "A".repeat(35000);
    const responsePromise = streamAntigravityResponse({
      messages: [
        {
          id: "u1",
          parts: [{ text: largePrompt, type: "text" }],
          role: "user",
        },
      ],
      model: "gemini-3.8-flash",
      projectPath: "D:/project",
    });

    while (spawnCalls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fakeChild.emit("close", 0);
    const response = await responsePromise;
    await readChunks(response);

    expect(spawnCalls.length).toBe(1);
    const { args, options } = spawnCalls[0];
    expect(args).toContain("--input-format");
    expect(args).toContain("stream-json");
    expect(args).not.toContain("-p");
    expect(options.stdio[0]).toBe("pipe");
    const parsed = JSON.parse(writtenStdin.trim());
    expect(parsed).toEqual({
      event: "user",
      message: { content: largePrompt },
    });
  });

  it("bounds reconstructed multi-turn prompts under agy's UTF-8 limit while preserving the latest request", async () => {
    const {
      ANTIGRAVITY_RECONSTRUCTED_PROMPT_BOUND,
      streamAntigravityResponse,
    } = await import("./antigravity-stream.js");

    let writtenStdin = "";
    fakeChild.stdin = new PassThrough();
    fakeChild.stdin.on("data", (d) => {
      writtenStdin += d.toString();
    });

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

    const responsePromise = streamAntigravityResponse({
      messages: longMessages,
      model: "gemini-3.8-flash",
      projectPath: "D:/project",
    });

    while (spawnCalls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fakeChild.emit("close", 0);
    const response = await responsePromise;
    await readChunks(response);

    const parsed = JSON.parse(writtenStdin.trim());
    const content = parsed.message.content;
    expect(Buffer.byteLength(content, "utf8")).toBeLessThanOrEqual(
      ANTIGRAVITY_RECONSTRUCTED_PROMPT_BOUND.maxBytes,
    );
    expect(content).not.toContain("Older turn 0");
    expect(content).toContain(
      "USER:\ncommit each recent change as a separate commit",
    );
    expect(content).toContain(
      "Continue the conversation naturally and complete the user's latest request.",
    );
  });

  it("maps default ask permissionMode to --mode plan", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const responsePromise = streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Inspect", type: "text" }], role: "user" },
      ],
      permissionMode: "ask",
      projectPath: "D:/project",
    });

    while (spawnCalls.length === 0) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fakeChild.emit("close", 0);
    const response = await responsePromise;
    await readChunks(response);

    expect(spawnCalls.length).toBe(1);
    const { args } = spawnCalls[0];
    expect(args).toContain("--mode");
    expect(args).toContain("plan");
  });

  it("surfaces soft-denied command as tool error in headless mode", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const responsePromise = streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Run ls", type: "text" }], role: "user" },
      ],
      permissionMode: "ask",
      projectPath: "D:/project",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    // When agy soft-denies a command in print mode, state is DONE, output is undefined
    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "step_update",
        step_update: {
          state: "DONE",
          step_index: 0,
          step_type: "tool",
          tool_info: {
            parameters: { CommandLine: "ls" },
            tool_name: "run_command",
          },
        },
      })}\n`,
    );

    fakeChild.emit("close", 0);

    const response = await responsePromise;
    const chunks = await readChunks(response);

    const toolError = chunks.find((c) => c.type === "tool-output-error");
    expect(toolError).toBeDefined();
    expect(toolError.errorText).toContain("Action was denied (headless mode)");
  });

  it("surfaces denied_actions in result event as policy notice", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const responsePromise = streamAntigravityResponse({
      messages: [
        {
          id: "u1",
          parts: [{ text: "Run npm install", type: "text" }],
          role: "user",
        },
      ],
      projectPath: "D:/project",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "result",
        result: {
          denied_actions: [{ action: "command", display_name: "RunCommand" }],
          response: "Finished without executing command",
          status: "SUCCESS",
        },
      })}\n`,
    );

    fakeChild.emit("close", 0);

    const response = await responsePromise;
    const chunks = await readChunks(response);

    const policyError = chunks.find(
      (c) =>
        c.type === "tool-output-error" &&
        c.errorText.includes("Actions denied by policy"),
    );
    expect(policyError).toBeDefined();
    expect(policyError.errorText).toContain("RunCommand");
  });

  it("captures non-SUCCESS status in result event and surfaces it upon completion", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const response = await streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Fix bug", type: "text" }], role: "user" },
      ],
      model: "gemini-3.8-flash",
      projectPath: "D:/project",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "result",
        result: {
          error: { message: "Invalid model selection" },
          status: "INVALID",
        },
      })}\n`,
    );

    await new Promise((resolve) => setTimeout(resolve, 10));
    fakeChild.emit("close", 0);

    const chunks = await readChunks(response);
    const errorChunk = chunks.find((c) => c.type === "error");
    expect(errorChunk).toBeDefined();
    expect(errorChunk.errorText).toContain("Invalid model selection");
  });

  it("captures result error event and surfaces it upon completion", async () => {
    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    const response = await streamAntigravityResponse({
      messages: [
        { id: "u1", parts: [{ text: "Fix bug", type: "text" }], role: "user" },
      ],
      model: "gemini-3.8-flash",
      projectPath: "D:/project",
    });

    await new Promise((resolve) => setTimeout(resolve, 10));

    fakeChild.stdout.write(
      `${JSON.stringify({
        event: "result",
        result: {
          error: "Antigravity quota exceeded.",
          status: "ERROR",
        },
      })}\n`,
    );

    await new Promise((resolve) => setTimeout(resolve, 10));
    fakeChild.emit("close", 0);

    const chunks = await readChunks(response);
    const errorChunk = chunks.find((c) => c.type === "error");
    expect(errorChunk).toBeDefined();
    expect(errorChunk.errorText).toContain("Antigravity quota exceeded.");
  });

  it("rejects unsafe shell arguments when batch shell launch is enabled", async () => {
    const { resolveAntigravityCliLaunch } = await import(
      "../providers/antigravity-cli.js"
    );
    vi.mocked(resolveAntigravityCliLaunch).mockResolvedValueOnce({
      argsPrefix: [],
      command: "agy.bat",
      shell: true,
    });

    const { streamAntigravityResponse } = await import(
      "./antigravity-stream.js"
    );

    await expect(
      streamAntigravityResponse({
        messages: [
          {
            id: "u1",
            parts: [{ text: "Fix bug", type: "text" }],
            role: "user",
          },
        ],
        model: "gemini-3.8-flash & calc.exe",
        projectPath: "D:/project",
      }),
    ).rejects.toThrow(/Unsupported model/);
  });
});

describe("resolveAntigravityContextWindow", () => {
  it("returns 1_000_000 for Gemini models", async () => {
    const { resolveAntigravityContextWindow } = await import(
      "./antigravity-stream.js"
    );
    expect(resolveAntigravityContextWindow("gemini-3.8-flash")).toBe(1_000_000);
    expect(resolveAntigravityContextWindow("gemini-3.8-pro")).toBe(1_000_000);
    expect(resolveAntigravityContextWindow("GEMINI-2.5-FLASH")).toBe(1_000_000);
  });

  it("returns 200_000 for Claude models", async () => {
    const { resolveAntigravityContextWindow } = await import(
      "./antigravity-stream.js"
    );
    expect(resolveAntigravityContextWindow("claude-sonnet-4-6")).toBe(200_000);
    expect(resolveAntigravityContextWindow("claude-3-5-sonnet")).toBe(200_000);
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
