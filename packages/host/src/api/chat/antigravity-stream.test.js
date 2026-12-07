import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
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

  it("streams subsequent updates from transcript_full.jsonl while a schedule step blocks stream-json and deduplicates replay", async () => {
    const tempCliDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "dream-agy-transcript-"),
    );
    const previousCliDir = process.env.ANTIGRAVITY_CLI_DIR;
    process.env.ANTIGRAVITY_CLI_DIR = tempCliDir;

    try {
      const conversationId = "conv-schedule-blocked";
      const logsDir = path.join(
        tempCliDir,
        "brain",
        conversationId,
        ".system_generated",
        "logs",
      );
      await fs.mkdir(logsDir, { recursive: true });
      const transcriptPath = path.join(logsDir, "transcript_full.jsonl");

      // Prior turn history plus the active schedule step.
      const initialEntries = [
        {
          content: "old user prompt",
          step_index: 0,
          status: "DONE",
          type: "USER_INPUT",
        },
        {
          content: "old assistant reply that must not replay",
          step_index: 1,
          status: "DONE",
          type: "PLANNER_RESPONSE",
        },
        {
          step_index: 77,
          status: "DONE",
          tool_calls: [
            {
              args: { CronExpression: "*/5 * * * *", Prompt: "Check status" },
              name: "schedule",
            },
          ],
          type: "PLANNER_RESPONSE",
        },
        {
          content:
            "Created At: 2026-12-07T14:55:16-08:00\nTool is running as a background task",
          step_index: 78,
          status: "RUNNING",
          type: "GENERIC",
        },
      ];
      await fs.writeFile(
        transcriptPath,
        `${initialEntries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
        "utf8",
      );

      const { streamAntigravityResponse } = await import(
        "./antigravity-stream.js"
      );

      const response = await streamAntigravityResponse({
        messages: [
          {
            id: "u1",
            parts: [{ text: "Monitor progress", type: "text" }],
            role: "user",
          },
        ],
        model: "gemini-4-neon-high",
        permissionMode: "full-access",
        projectPath: "D:/project",
        resumeSessionId: conversationId,
        transcriptPollIntervalMs: 15,
      });

      // Read SSE chunks live while the child process stays open.
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const received = [];
      let sseBuffer = "";
      const pump = (async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });
          const lines = sseBuffer.split("\n");
          sseBuffer = lines.pop() ?? "";
          for (const line of lines) {
            if (line.startsWith("data: ") && line !== "data: [DONE]") {
              received.push(JSON.parse(line.slice(6)));
            }
          }
        }
      })();

      const waitForChunk = async (predicate, timeoutMs = 2000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (received.some(predicate)) return;
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        throw new Error("Timed out waiting for streamed chunk");
      };

      await new Promise((resolve) => setTimeout(resolve, 10));

      // stream-json emits init and blocks at step 78 (ACTIVE schedule).
      fakeChild.stdout.write(
        `${JSON.stringify({ conversation_id: conversationId, event: "init" })}\n`,
      );
      fakeChild.stdout.write(
        `${JSON.stringify({
          event: "step_update",
          step_update: {
            conversation_id: conversationId,
            state: "ACTIVE",
            step_index: 78,
            step_type: "tool",
            tool_info: {
              parameters: {
                CronExpression: "*/5 * * * *",
                Prompt: "Check status",
              },
              tool_name: "schedule",
            },
            tool_name: "schedule",
          },
        })}\n`,
      );

      // Append step 79 and a cron iteration (steps 80-84) to the on-disk transcript
      // while stream-json stays completely silent on step 78.
      const liveEntries = [
        {
          content: "Monitoring started.",
          step_index: 79,
          status: "DONE",
          type: "PLANNER_RESPONSE",
        },
        {
          content: "<SYSTEM_MESSAGE>cron tick 1</SYSTEM_MESSAGE>",
          step_index: 80,
          status: "DONE",
          type: "SYSTEM_MESSAGE",
        },
        {
          step_index: 81,
          status: "DONE",
          tool_calls: [
            { args: { CommandLine: "nvidia-smi" }, name: "run_command" },
            { args: { Path: "d:\\jav\\state.json" }, name: "read_file" },
          ],
          type: "PLANNER_RESPONSE",
        },
        {
          content:
            "Created At: 2026-12-07T14:58:04-08:00\nCompleted At: 2026-12-07T14:58:05-08:00\nGPU 42%",
          step_index: 82,
          status: "DONE",
          type: "GENERIC",
        },
        {
          content:
            'Created At: 2026-12-07T14:58:04-08:00\nCompleted At: 2026-12-07T14:58:05-08:00\n{"status":"processing"}',
          step_index: 83,
          status: "DONE",
          type: "GENERIC",
        },
        {
          content: "Status Update: 50% complete.",
          step_index: 84,
          status: "DONE",
          type: "PLANNER_RESPONSE",
        },
      ];
      await fs.appendFile(
        transcriptPath,
        `${liveEntries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
        "utf8",
      );

      // Verify updates arrive LIVE before step 78 completes.
      await waitForChunk(
        (chunk) =>
          chunk.type === "text-delta" &&
          chunk.delta.includes("Status Update: 50% complete."),
      );

      // Now stream-json finally unblocks and replays steps 78..84.
      for (const replay of [
        {
          event: "step_update",
          step_update: {
            conversation_id: conversationId,
            state: "DONE",
            step_index: 78,
            step_type: "tool",
            tool_info: { output: "Schedule completed", tool_name: "schedule" },
            tool_name: "schedule",
          },
        },
        {
          event: "step_update",
          step_update: {
            conversation_id: conversationId,
            state: "DONE",
            step_index: 79,
            step_type: "agent_response",
            text_delta: "Monitoring started.",
          },
        },
        {
          event: "step_update",
          step_update: {
            conversation_id: conversationId,
            state: "ACTIVE",
            step_index: 82,
            step_type: "tool",
            tool_info: {
              parameters: { CommandLine: "nvidia-smi" },
              tool_name: "run_command",
            },
            tool_name: "run_command",
          },
        },
        {
          event: "step_update",
          step_update: {
            conversation_id: conversationId,
            state: "DONE",
            step_index: 82,
            step_type: "tool",
            tool_info: { output: "GPU 42%", tool_name: "run_command" },
            tool_name: "run_command",
          },
        },
        {
          event: "step_update",
          step_update: {
            conversation_id: conversationId,
            state: "DONE",
            step_index: 84,
            step_type: "agent_response",
            text_delta: "Status Update: 50% complete.",
          },
        },
        {
          event: "result",
          result: {
            conversation_id: conversationId,
            response: "Monitoring started.\nStatus Update: 50% complete.",
            status: "SUCCESS",
            usage: {
              cache_read_tokens: 100,
              input_tokens: 200,
              output_tokens: 50,
            },
          },
        },
      ]) {
        fakeChild.stdout.write(`${JSON.stringify(replay)}\n`);
      }

      await new Promise((resolve) => setTimeout(resolve, 20));
      fakeChild.emit("close", 0);
      await pump;

      const textCombined = received
        .filter((chunk) => chunk.type === "text-delta")
        .map((chunk) => chunk.delta)
        .join("");
      expect(textCombined).not.toContain("old assistant reply");
      expect(textCombined.match(/Monitoring started\./g)).toHaveLength(1);
      expect(textCombined.match(/Status Update: 50% complete\./g)).toHaveLength(
        1,
      );

      const step82Outputs = received.filter(
        (chunk) =>
          chunk.type === "tool-output-available" &&
          chunk.toolCallId === "antigravity-step-82",
      );
      expect(step82Outputs).toHaveLength(1);
      expect(step82Outputs[0].output).toBe("GPU 42%");

      const step83Inputs = received.filter(
        (chunk) =>
          chunk.type === "tool-input-available" &&
          chunk.toolCallId === "antigravity-step-83",
      );
      expect(step83Inputs).toHaveLength(1);
      expect(step83Inputs[0].input).toMatchObject({
        filePath: "d:\\jav\\state.json",
        path: "d:\\jav\\state.json",
      });

      const step78Output = received.find(
        (chunk) =>
          chunk.type === "tool-output-available" &&
          chunk.toolCallId === "antigravity-step-78",
      );
      expect(step78Output?.output).toBe("Schedule completed");
    } finally {
      if (previousCliDir === undefined) {
        delete process.env.ANTIGRAVITY_CLI_DIR;
      } else {
        process.env.ANTIGRAVITY_CLI_DIR = previousCliDir;
      }
      await fs.rm(tempCliDir, { force: true, recursive: true });
    }
  });

  it("falls back to compact transcript.jsonl, parses JSON-encoded args, reports tool errors, and completes nested running tasks", async () => {
    const tempCliDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "dream-agy-compact-"),
    );
    const previousCliDir = process.env.ANTIGRAVITY_CLI_DIR;
    process.env.ANTIGRAVITY_CLI_DIR = tempCliDir;

    try {
      const conversationId = "conv-compact-nested";
      const logsDir = path.join(
        tempCliDir,
        "brain",
        conversationId,
        ".system_generated",
        "logs",
      );
      await fs.mkdir(logsDir, { recursive: true });
      const compactPath = path.join(logsDir, "transcript.jsonl");

      const entries = [
        {
          step_index: 1,
          status: "DONE",
          tool_calls: [
            { args: { CommandLine: '"sleep 10"' }, name: "run_command" },
          ],
          type: "PLANNER_RESPONSE",
        },
        {
          content: "Created At: 2026-12-07T15:00:00-08:00\nRunning in bg",
          step_index: 2,
          status: "RUNNING",
          type: "GENERIC",
        },
        {
          content: "Checking helper and launching nested task.",
          step_index: 3,
          status: "DONE",
          thinking: "Need to inspect missing file and spawn nested bg job.",
          tool_calls: [
            { args: { Path: '"missing.txt"' }, name: "read_file" },
            { args: { CommandLine: '"echo nested"' }, name: "run_command" },
          ],
          type: "PLANNER_RESPONSE",
        },
        {
          content:
            "Created At: 2026-12-07T15:00:01-08:00\nCompleted At: 2026-12-07T15:00:01-08:00\nEncountered error in step execution: file does not exist",
          error: "file does not exist",
          step_index: 4,
          status: "ERROR",
          type: "GENERIC",
        },
        {
          content:
            "Created At: 2026-12-07T15:00:01-08:00\nTool is running as a background task",
          step_index: 5,
          status: "RUNNING",
          type: "GENERIC",
        },
      ];
      await fs.writeFile(
        compactPath,
        `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
        "utf8",
      );

      const { streamAntigravityResponse } = await import(
        "./antigravity-stream.js"
      );

      const response = await streamAntigravityResponse({
        messages: [
          {
            id: "u1",
            parts: [{ text: "Run background job", type: "text" }],
            role: "user",
          },
        ],
        model: "gemini-4-carbon-low",
        permissionMode: "full-access",
        projectPath: "D:/project",
        transcriptPollIntervalMs: 15,
      });

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const received = [];
      let sseBuffer = "";
      const pump = (async () => {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });
          const lines = sseBuffer.split("\n");
          sseBuffer = lines.pop() ?? "";
          for (const line of lines) {
            if (line.startsWith("data: ") && line !== "data: [DONE]") {
              received.push(JSON.parse(line.slice(6)));
            }
          }
        }
      })();

      const waitForChunk = async (predicate, timeoutMs = 2000) => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (received.some(predicate)) return;
          await new Promise((resolve) => setTimeout(resolve, 15));
        }
        throw new Error("Timed out waiting for streamed chunk");
      };

      await new Promise((resolve) => setTimeout(resolve, 10));

      fakeChild.stdout.write(
        `${JSON.stringify({ conversation_id: conversationId, event: "init" })}\n`,
      );
      fakeChild.stdout.write(
        `${JSON.stringify({
          event: "step_update",
          step_update: {
            conversation_id: conversationId,
            state: "ACTIVE",
            step_index: 2,
            step_type: "tool",
            tool_info: {
              parameters: { CommandLine: "sleep 10" },
              tool_name: "run_command",
            },
            tool_name: "run_command",
          },
        })}\n`,
      );

      // Wait until step 4 error and step 5 start are streamed from compact transcript.
      await waitForChunk(
        (chunk) =>
          chunk.type === "tool-output-error" &&
          chunk.toolCallId === "antigravity-step-4",
      );
      await waitForChunk(
        (chunk) =>
          chunk.type === "tool-input-available" &&
          chunk.toolCallId === "antigravity-step-5",
      );

      // Now stream-json finishes step 2 and later completes nested step 5.
      for (const replay of [
        {
          event: "step_update",
          step_update: {
            conversation_id: conversationId,
            state: "DONE",
            step_index: 2,
            step_type: "tool",
            tool_info: { output: "slept", tool_name: "run_command" },
            tool_name: "run_command",
          },
        },
        {
          event: "step_update",
          step_update: {
            conversation_id: conversationId,
            state: "DONE",
            step_index: 5,
            step_type: "tool",
            tool_info: { output: "nested", tool_name: "run_command" },
            tool_name: "run_command",
          },
        },
        {
          event: "result",
          result: { conversation_id: conversationId, status: "SUCCESS" },
        },
      ]) {
        fakeChild.stdout.write(`${JSON.stringify(replay)}\n`);
      }

      await new Promise((resolve) => setTimeout(resolve, 20));
      fakeChild.emit("close", 0);
      await pump;

      const reasoning = received
        .filter((chunk) => chunk.type === "reasoning-delta")
        .map((chunk) => chunk.delta)
        .join("");
      expect(reasoning).toContain("Need to inspect missing file");

      const step4Input = received.find(
        (chunk) =>
          chunk.type === "tool-input-available" &&
          chunk.toolCallId === "antigravity-step-4",
      );
      expect(step4Input?.input).toMatchObject({
        filePath: "missing.txt",
        path: "missing.txt",
      });

      const step4Error = received.find(
        (chunk) =>
          chunk.type === "tool-output-error" &&
          chunk.toolCallId === "antigravity-step-4",
      );
      expect(step4Error?.errorText).toBe("file does not exist");

      const step5Input = received.find(
        (chunk) =>
          chunk.type === "tool-input-available" &&
          chunk.toolCallId === "antigravity-step-5",
      );
      expect(step5Input?.input).toMatchObject({ command: "echo nested" });

      const step5Output = received.find(
        (chunk) =>
          chunk.type === "tool-output-available" &&
          chunk.toolCallId === "antigravity-step-5",
      );
      expect(step5Output?.output).toBe("nested");
    } finally {
      if (previousCliDir === undefined) {
        delete process.env.ANTIGRAVITY_CLI_DIR;
      } else {
        process.env.ANTIGRAVITY_CLI_DIR = previousCliDir;
      }
      await fs.rm(tempCliDir, { force: true, recursive: true });
    }
  });
});

describe("resolveAntigravityTranscriptPaths", () => {
  it("rejects path traversal conversation IDs", async () => {
    const { resolveAntigravityTranscriptPaths } = await import(
      "./antigravity-transcript.js"
    );
    expect(resolveAntigravityTranscriptPaths("../escape")).toBeNull();
    expect(resolveAntigravityTranscriptPaths("a/b")).toBeNull();
    expect(resolveAntigravityTranscriptPaths("a\\b")).toBeNull();
    expect(resolveAntigravityTranscriptPaths("")).toBeNull();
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
