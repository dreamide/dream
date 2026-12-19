// The Antigravity (`agy`) Provider adapter over `acp-stream.js` and the
// shared persistent `agy acp` process (`antigravity-acp-client.js`).

import { randomUUID } from "node:crypto";
import { getToolKindForName } from "@dream/protocol/tool-call.js";
import { resolveAntigravityEffort } from "../providers/antigravity-cli.js";
import {
  createAcpSessionBridge,
  flattenAcpContent,
  isWorkspaceEditPath,
  streamAcpResponse,
} from "./acp-stream.js";
import { getAntigravityAcpClient } from "./antigravity-acp-client.js";
import {
  ANTIGRAVITY_QUESTION_TOOL,
  parseAntigravityQuestions,
  readAntigravityQuestionResponse,
} from "./antigravity-questions.js";
import { getMessageFileParts } from "./attachment-content.js";
import { getLatestUserMessage } from "./turn-prompt.js";

// Antigravity CLI hard-truncates USER_INPUT from the tail at 192,000 UTF-8
// bytes (including its `<USER_REQUEST>\n` wrapper), which silently drops the
// latest user message at the end of a reconstructed transcript. Keep
// reconstructed prompts below that cap so Dream drops oldest messages first.
export const ANTIGRAVITY_RECONSTRUCTED_PROMPT_BOUND = Object.freeze({
  maxBytes: 180_000,
  maxMessageChars: 40_000,
  maxToolValueChars: 6_000,
});

const ANTIGRAVITY_PROMPT_FORM = {
  bound: ANTIGRAVITY_RECONSTRUCTED_PROMPT_BOUND,
  label: "Antigravity",
  plain: true,
  runtimeDescription:
    "You are Google Antigravity running inside the Dream desktop IDE with native project tools.",
  systemPrompt:
    "Complete the user's request using the active project when relevant.",
};

// Keep cancellation grace below TURN_STOP_GRACE_MS (1000ms) so `execute`
// settles cleanly, closes open parts, and lets the host persist all streamed
// text, tool calls, and `remoteConversationId`.
const CANCEL_GRACE_MS = 600;
const IMAGE_DATA_URL_PATTERN = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i;

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const getFirstString = (...values) => {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
};

const toFiniteNumber = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export const resolveAntigravityContextWindow = (model) => {
  if (typeof model === "string") {
    const lower = model.toLowerCase();
    if (lower.includes("gemini")) return 1_000_000;
    if (lower.includes("claude")) return 200_000;
  }
  return undefined;
};

export const normalizeAntigravityToolName = (rawName, kind) => {
  const cleaned =
    typeof rawName === "string"
      ? rawName.replace(/^default_api:/, "").trim()
      : "";
  if (cleaned) return cleaned;
  const normalizedKind = String(kind ?? "").toLowerCase();
  if (normalizedKind === "execute") return "run_command";
  if (normalizedKind === "read") return "read_file";
  if (["edit", "delete", "move"].includes(normalizedKind)) return "edit_file";
  if (normalizedKind === "search") return "grep_search";
  if (normalizedKind === "fetch") return "web_fetch";
  return "tool";
};

export const normalizeAntigravityToolInput = (toolName, toolCall) => {
  const rawArgs = isRecord(toolCall?.args) ? toolCall.args : {};
  const rawInput = isRecord(toolCall?.rawInput) ? toolCall.rawInput : {};
  const params = { ...rawArgs, ...rawInput };
  const firstLocation = Array.isArray(toolCall?.locations)
    ? toolCall.locations[0]
    : null;

  const normalized = { ...params };
  const filePath = getFirstString(
    params.Path,
    params.path,
    params.filePath,
    params.file_path,
    params.TargetFile,
    firstLocation?.path,
  );
  if (filePath) {
    normalized.filePath = filePath;
    normalized.path = filePath;
  }

  if (params.DirectoryPath !== undefined && !normalized.directory) {
    normalized.directory = params.DirectoryPath;
    if (!normalized.path) normalized.path = params.DirectoryPath;
  }
  if (params.Target !== undefined && normalized.old_string === undefined) {
    normalized.old_string = params.Target;
  }
  if (params.Replacement !== undefined && normalized.new_string === undefined) {
    normalized.new_string = params.Replacement;
  }
  if (params.Content !== undefined && normalized.content === undefined) {
    normalized.content = params.Content;
  }
  if (params.StartLine !== undefined && normalized.startLine === undefined) {
    normalized.startLine = params.StartLine;
  }
  if (params.EndLine !== undefined && normalized.endLine === undefined) {
    normalized.endLine = params.EndLine;
  }
  if (params.CommandLine !== undefined && !normalized.command) {
    normalized.command = params.CommandLine;
  }
  if (params.Query !== undefined && !normalized.query) {
    normalized.query = params.Query;
  }
  if (params.Pattern !== undefined && !normalized.pattern) {
    normalized.pattern = params.Pattern;
  }

  if (getToolKindForName(toolName) === "agent") {
    if (params.Role !== undefined && !normalized.role) {
      normalized.role = params.Role;
    }
    if (params.TypeName !== undefined && !normalized.subagent_type) {
      normalized.subagent_type = params.TypeName;
    }
    if (params.Prompt !== undefined && !normalized.description) {
      normalized.description = params.Prompt;
    }
  }

  return normalized;
};

export const extractAntigravityToolOutput = (toolCall, toolName) => {
  const rawOutput = toolCall?.rawOutput;
  if (typeof rawOutput === "string") return rawOutput;
  if (isRecord(rawOutput)) {
    if (typeof rawOutput.output === "string") return rawOutput.output;
    if (typeof rawOutput.text === "string") return rawOutput.text;
  }
  const flattened = flattenAcpContent(toolCall?.content);
  if (flattened !== null) return flattened;
  if (rawOutput !== undefined) return rawOutput;
  if (toolName === "schedule") {
    const input = toolCall?.input ?? toolCall?.rawInput ?? toolCall?.args;
    if (isRecord(input) && typeof input.DurationSeconds === "number") {
      return `Timer fired (${input.DurationSeconds}s)`;
    }
    return "Schedule completed";
  }
  return null;
};

const extractAntigravityToolError = (toolCall, toolName) => {
  const rawOutput = toolCall?.rawOutput;
  if (typeof rawOutput === "string" && rawOutput.trim()) return rawOutput;
  if (isRecord(rawOutput)) {
    const detail = getFirstString(
      rawOutput.error?.message,
      rawOutput.error,
      rawOutput.message,
      rawOutput.output,
    );
    if (detail) return detail;
  }
  if (Array.isArray(toolCall?.content)) {
    const text = toolCall.content
      .filter((entry) => entry?.type === "content" && entry.content?.text)
      .map((entry) => entry.content.text)
      .join("\n")
      .trim();
    if (text) return text;
  }
  if (toolCall?.status === "cancelled") {
    return `${toolCall?.title || toolName} was cancelled.`;
  }
  return `${toolCall?.title || toolName} failed.`;
};

export const normalizeAntigravityAcpUsage = (usage) => {
  if (!isRecord(usage)) return null;
  const inputTokens = toFiniteNumber(usage.inputTokens);
  const outputTokens = toFiniteNumber(usage.outputTokens);
  if (inputTokens === undefined && outputTokens === undefined) return null;
  return {
    cacheReadTokens: toFiniteNumber(usage.cachedReadTokens) ?? 0,
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    reasoningTokens: toFiniteNumber(usage.thoughtTokens) ?? 0,
  };
};

// Antigravity ACP's `auto` mode enables its terminal sandbox, which fails with
// STATUS_DLL_INIT_FAILED (-1073741502) on Windows. Keep `full-access` in
// `default` mode and auto-approve every `session/request_permission` in the
// bridge instead.
const mapPermissionModeToAcpMode = (permissionMode) =>
  permissionMode === "auto-accept-edits" ? "accept-edits" : "default";

const extractLatestUserImageBlocks = (messages) => {
  const latestUserMessage = getLatestUserMessage(messages);
  if (!latestUserMessage) return [];
  const blocks = [];
  for (const part of getMessageFileParts(latestUserMessage)) {
    if (typeof part.url !== "string") continue;
    const match = IMAGE_DATA_URL_PATTERN.exec(part.url);
    if (!match) continue;
    blocks.push({
      data: match[2],
      mimeType: match[1].toLowerCase(),
      type: "image",
    });
  }
  return blocks;
};

const handleAntigravityElicitation = async ({ params, signal, turn }) => {
  if (signal?.aborted) return { action: "cancel" };
  const questions = parseAntigravityQuestions(params);
  if (!questions.length) return { action: "decline" };

  const toolCallId =
    params.toolCallId && !turn.hasStartedTool(params.toolCallId)
      ? params.toolCallId
      : randomUUID();
  const response = await turn.approval({
    input: { questions },
    signal,
    title: params.message,
    toolCallId,
    toolName: ANTIGRAVITY_QUESTION_TOOL,
  });
  if (signal?.aborted || !response.approved) {
    turn.toolOutput(toolCallId, null);
    return { action: "cancel" };
  }

  const result = readAntigravityQuestionResponse(questions, response.reason);
  if (!result) {
    turn.toolError(toolCallId, "Invalid question response.");
    return { action: "decline" };
  }
  turn.toolOutput(toolCallId, { answers: result.answers });
  return { action: "accept", content: result.content };
};

export const antigravityAcpAdapter = {
  buildPromptBlocks: ({ messages, prompt }) => [
    { text: prompt, type: "text" },
    ...extractLatestUserImageBlocks(messages),
  ],
  cancelGraceMs: CANCEL_GRACE_MS,
  configureSession: async (
    client,
    { model, permissionMode, reasoningEffort, sessionId, sessionState },
  ) => {
    const targetModeId = mapPermissionModeToAcpMode(permissionMode);
    if (sessionState?.modes?.currentModeId !== targetModeId) {
      await client.request("session/set_mode", {
        modeId: targetModeId,
        sessionId,
      });
    }
    const trimmedModel = typeof model === "string" ? model.trim() : "";
    if (trimmedModel && sessionState?.models?.currentModelId !== trimmedModel) {
      await client.request("session/set_model", {
        modelId: trimmedModel,
        sessionId,
      });
    }
    const effectiveEffort = resolveAntigravityEffort(model, reasoningEffort);
    if (effectiveEffort) {
      await client.request("session/set_config_option", {
        configId: "thought_level",
        sessionId,
        value: effectiveEffort,
      });
    }
  },
  defaultToolTitle: (toolCall) => toolCall.toolName,
  errorToolStatuses: ["failed", "error", "cancelled"],
  extractToolError: extractAntigravityToolError,
  extractToolOutput: extractAntigravityToolOutput,
  getContextWindow: (_init, model) => resolveAntigravityContextWindow(model),
  getToolName: (toolCall) =>
    normalizeAntigravityToolName(toolCall?.name, toolCall?.kind),
  getUsage: (promptResult) => normalizeAntigravityAcpUsage(promptResult?.usage),
  isWorkspaceEdit: (toolCall, projectPath) =>
    getToolKindForName(toolCall.toolName) === "write" &&
    isWorkspaceEditPath(toolCall, projectPath),
  label: "Antigravity",
  normalizeToolInput: normalizeAntigravityToolInput,
  onRequest: ({ method, params, signal, turn }) => {
    if (method === "elicitation/create") {
      return handleAntigravityElicitation({ params, signal, turn });
    }
    return Promise.reject(
      new Error(`Unsupported Antigravity ACP request: ${method}`),
    );
  },
  onToolUpdate: (turn, toolCall) => {
    if (
      toolCall.toolName === "update_steps" ||
      getToolKindForName(toolCall.toolName) === "todo"
    ) {
      turn.todosFromTool({ input: toolCall.input, name: toolCall.toolName });
    }
  },
  promptForm: ANTIGRAVITY_PROMPT_FORM,
  promptTimeoutMs: null,
  provider: "antigravity",
  reportSessionBeforeConfigure: true,
  shouldEmitTool: (_toolCall, toolName) =>
    toolName !== ANTIGRAVITY_QUESTION_TOOL,
  acquireSession: async ({
    life,
    preparedAttachments,
    projectPath,
    resumeSessionId,
  }) => {
    const client = await getAntigravityAcpClient();
    if (life.aborted) return null;

    const additionalDirectories = preparedAttachments?.directory
      ? [preparedAttachments.directory]
      : [];

    let sessionId = null;
    let resumed = false;
    let freshReason = null;
    let sessionState = null;

    if (resumeSessionId) {
      if (
        client.hasSession(resumeSessionId) &&
        additionalDirectories.length === 0
      ) {
        sessionId = resumeSessionId;
        resumed = true;
      } else {
        try {
          sessionState = await client.request("session/resume", {
            cwd: projectPath,
            mcpServers: [],
            sessionId: resumeSessionId,
            ...(additionalDirectories.length > 0
              ? { additionalDirectories }
              : {}),
          });
          if (life.aborted) return null;
          sessionId = sessionState?.sessionId || resumeSessionId;
          resumed = true;
          client.markKnownSession(sessionId);
        } catch (error) {
          sessionId = null;
          freshReason = `Antigravity could not resume the saved session: ${
            error instanceof Error ? error.message : String(error)
          }`;
        }
      }
    }

    if (!sessionId) {
      sessionState = await client.request("session/new", {
        cwd: projectPath,
        mcpServers: [],
        ...(additionalDirectories.length > 0 ? { additionalDirectories } : {}),
      });
      if (life.aborted) return null;
      sessionId = sessionState?.sessionId;
      if (!sessionId) {
        throw new Error("Antigravity did not return a session id.");
      }
      client.markKnownSession(sessionId);
    }

    return {
      connection: client,
      freshReason,
      initializeResult: client.getInitializeResult(),
      resumed,
      sessionId,
      sessionState,
    };
  },
};

/**
 * Translates Antigravity ACP `session/update` notifications, permission
 * requests, and elicitations onto an Agent turn.
 */
export const createAntigravitySessionBridge = ({
  approvalSignal,
  permissionMode = "ask",
  projectPath,
  turn,
}) => {
  const bridge = createAcpSessionBridge({
    adapter: antigravityAcpAdapter,
    approvalSignal,
    permissionMode,
    projectPath,
    turn,
  });
  return {
    getContextWindow: bridge.getContextWindow,
    handleElicitation: (params) =>
      handleAntigravityElicitation({ params, signal: approvalSignal, turn }),
    handlePermissionRequest: bridge.handlePermissionRequest,
    handleUpdate: bridge.handleUpdate,
  };
};

export const streamAntigravityResponse = (options) =>
  streamAcpResponse({
    ...options,
    adapter: antigravityAcpAdapter,
    messages: options.messages ?? [],
    permissionMode: options.permissionMode ?? "ask",
  });
