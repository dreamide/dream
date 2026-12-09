// The Antigravity (`agy`) translator over a shared persistent `agy acp`
// process (antigravity-acp-client.js).
//
// Using the shared ACP server instead of spawning one-shot `agy -p` runs per
// turn avoids server restarts between consecutive turns, eliminates
// stream-json head-of-line blocking during active background tasks/timers,
// streams mid-turn prose, thoughts, tool calls and reactive wakeup turns in
// real time, and supports clean `session/cancel` without losing streamed work.

import { randomUUID } from "node:crypto";
import path from "node:path";
import {
  getToolKindForName,
  isBotMemoryToolName,
} from "@dream/protocol/tool-call.js";
import { resolveAntigravityEffort } from "../providers/antigravity-cli.js";
import { choosePermissionOption } from "./acp-stream.js";
import { streamAgentTurn } from "./agent-turn.js";
import { getAntigravityAcpClient } from "./antigravity-acp-client.js";
import {
  ANTIGRAVITY_QUESTION_TOOL,
  parseAntigravityQuestions,
  readAntigravityQuestionResponse,
} from "./antigravity-questions.js";
import { getMessageFileParts } from "./attachment-content.js";
import {
  boundForContextWindow,
  buildTurnPrompt,
  getLatestUserMessage,
} from "./turn-prompt.js";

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
    if (typeof value === "string" && value.trim()) {
      return value;
    }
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
  if (cleaned) {
    return cleaned;
  }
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
    if (!normalized.path) {
      normalized.path = params.DirectoryPath;
    }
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
  if (typeof rawOutput === "string") {
    return rawOutput;
  }
  if (isRecord(rawOutput)) {
    if (typeof rawOutput.output === "string") {
      return rawOutput.output;
    }
    if (typeof rawOutput.text === "string") {
      return rawOutput.text;
    }
  }
  if (Array.isArray(toolCall?.content)) {
    const parts = toolCall.content.flatMap((entry) => {
      if (entry?.type === "content" && entry.content?.type === "text") {
        return [entry.content.text];
      }
      if (entry?.type === "diff") {
        return [
          {
            newText: entry.newText,
            oldText: entry.oldText ?? null,
            path: entry.path,
            type: "diff",
          },
        ];
      }
      return [];
    });
    if (parts.length === 1) return parts[0];
    if (parts.length > 1) return parts;
  }
  if (rawOutput !== undefined) {
    return rawOutput;
  }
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
  if (typeof rawOutput === "string" && rawOutput.trim()) {
    return rawOutput;
  }
  if (isRecord(rawOutput)) {
    const detail = getFirstString(
      rawOutput.error?.message,
      rawOutput.error,
      rawOutput.message,
      rawOutput.output,
    );
    if (detail) {
      return detail;
    }
  }
  if (Array.isArray(toolCall?.content)) {
    const text = toolCall.content
      .filter((entry) => entry?.type === "content" && entry.content?.text)
      .map((entry) => entry.content.text)
      .join("\n")
      .trim();
    if (text) {
      return text;
    }
  }
  if (toolCall?.status === "cancelled") {
    return `${toolCall?.title || toolName} was cancelled.`;
  }
  return `${toolCall?.title || toolName} failed.`;
};

export const normalizeAntigravityAcpUsage = (usage) => {
  if (!isRecord(usage)) {
    return null;
  }
  const inputTokens = toFiniteNumber(usage.inputTokens);
  const outputTokens = toFiniteNumber(usage.outputTokens);
  if (inputTokens === undefined && outputTokens === undefined) {
    return null;
  }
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
const mapPermissionModeToAcpMode = (permissionMode) => {
  if (permissionMode === "auto-accept-edits") {
    return "accept-edits";
  }
  return "default";
};

const isWorkspaceEdit = (toolCall, projectPath) => {
  if (getToolKindForName(toolCall.toolName) !== "write") {
    return false;
  }
  const paths = [
    ...(toolCall.locations ?? []).map((location) => location?.path),
    toolCall.input?.path,
    toolCall.input?.filePath,
  ].filter((value) => typeof value === "string" && value.length > 0);
  return (
    paths.length > 0 &&
    paths.every((filePath) => {
      const relative = path.relative(
        projectPath,
        path.resolve(projectPath, filePath),
      );
      return (
        relative !== ".." &&
        !relative.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(relative)
      );
    })
  );
};

const extractLatestUserImageBlocks = (messages) => {
  const latestUserMessage = getLatestUserMessage(messages);
  if (!latestUserMessage) {
    return [];
  }
  const blocks = [];
  for (const part of getMessageFileParts(latestUserMessage)) {
    if (typeof part.url !== "string") {
      continue;
    }
    const match = IMAGE_DATA_URL_PATTERN.exec(part.url);
    if (!match) {
      continue;
    }
    blocks.push({
      data: match[2],
      mimeType: match[1].toLowerCase(),
      type: "image",
    });
  }
  return blocks;
};

/**
 * Translates Antigravity ACP `session/update` notifications and permission
 * requests onto an Agent turn. Exported for unit testing.
 */
export const createAntigravitySessionBridge = ({
  approvalSignal,
  permissionMode = "ask",
  projectPath,
  turn,
}) => {
  const toolCalls = new Map();
  let contextWindow;

  const ensureToolStarted = (toolCall) => {
    const toolCallId = toolCall?.toolCallId;
    if (!toolCallId) {
      return null;
    }
    const previous = toolCalls.get(toolCallId) ?? {};
    const merged = { ...previous, ...toolCall };
    toolCalls.set(toolCallId, merged);

    const toolName = normalizeAntigravityToolName(merged.name, merged.kind);
    const input = normalizeAntigravityToolInput(toolName, merged);
    merged.toolName = toolName;
    merged.input = input;

    // The elicitation request supplies the renderable input and answer IDs.
    if (!previous.started && toolName !== ANTIGRAVITY_QUESTION_TOOL) {
      turn.toolStart({
        input,
        title: merged.title || toolName,
        toolCallId,
        toolName,
      });
      merged.started = true;
    }
    if (
      toolName === "update_steps" ||
      getToolKindForName(toolName) === "todo"
    ) {
      turn.todosFromTool({ input, name: toolName });
    }
    return merged;
  };

  const handleToolUpdate = (toolCall) => {
    const merged = ensureToolStarted(toolCall);
    if (!merged?.toolCallId || merged.toolName === ANTIGRAVITY_QUESTION_TOOL) {
      return;
    }
    const status = String(merged.status ?? "").toLowerCase();
    if (status === "failed" || status === "error" || status === "cancelled") {
      turn.toolError(
        merged.toolCallId,
        extractAntigravityToolError(merged, merged.toolName),
      );
      return;
    }
    if (status === "completed") {
      turn.toolOutput(
        merged.toolCallId,
        extractAntigravityToolOutput(merged, merged.toolName),
      );
    }
  };

  const handleUpdate = (params) => {
    const update = params?.update;
    if (!isRecord(update)) {
      return;
    }
    if (update.sessionUpdate === "agent_message_chunk") {
      const text = update.content?.text;
      if (typeof text === "string" && text.length > 0) {
        turn.text(text);
      }
      return;
    }
    if (update.sessionUpdate === "agent_thought_chunk") {
      const thought = update.content?.text;
      if (typeof thought === "string" && thought.length > 0) {
        turn.reasoning(thought);
      }
      return;
    }
    if (update.sessionUpdate === "plan") {
      turn.todos(update.entries);
      return;
    }
    if (update.sessionUpdate === "usage_update") {
      const size = toFiniteNumber(update.size);
      if (size && size > 0) {
        contextWindow = size;
      }
      return;
    }
    if (
      update.sessionUpdate === "tool_call" ||
      update.sessionUpdate === "tool_call_update"
    ) {
      handleToolUpdate(update);
    }
  };

  const handlePermissionRequest = async (params) => {
    if (approvalSignal?.aborted) {
      return { outcome: { outcome: "cancelled" } };
    }
    const toolCall = ensureToolStarted(params?.toolCall ?? {});
    const toolCallId = toolCall?.toolCallId;
    if (!toolCallId) {
      return { outcome: { outcome: "cancelled" } };
    }

    const options = Array.isArray(params?.options) ? params.options : [];
    const autoApprove =
      permissionMode === "full-access" ||
      isBotMemoryToolName(toolCall.title) ||
      isBotMemoryToolName(toolCall.toolName) ||
      (permissionMode === "auto-accept-edits" &&
        isWorkspaceEdit(toolCall, projectPath));

    if (autoApprove) {
      const optionId = choosePermissionOption(options, true, "once");
      return optionId
        ? { outcome: { optionId, outcome: "selected" } }
        : { outcome: { outcome: "cancelled" } };
    }

    const response = await turn.approval({
      input: toolCall.input,
      request: {
        input: toolCall.input,
        options,
        toolName: toolCall.toolName,
      },
      signal: approvalSignal,
      title: toolCall.title || toolCall.toolName,
      toolCallId,
      toolName: toolCall.toolName,
    });

    if (approvalSignal?.aborted) {
      return { outcome: { outcome: "cancelled" } };
    }
    const optionId = choosePermissionOption(
      options,
      response.approved,
      response.scope,
    );
    return optionId
      ? { outcome: { optionId, outcome: "selected" } }
      : { outcome: { outcome: "cancelled" } };
  };

  const handleElicitation = async (params) => {
    if (approvalSignal?.aborted) {
      return { action: "cancel" };
    }
    const questions = parseAntigravityQuestions(params);
    if (!questions.length) {
      return { action: "decline" };
    }

    const toolCallId =
      params.toolCallId && !turn.hasStartedTool(params.toolCallId)
        ? params.toolCallId
        : randomUUID();
    const response = await turn.approval({
      input: { questions },
      signal: approvalSignal,
      title: params.message,
      toolCallId,
      toolName: ANTIGRAVITY_QUESTION_TOOL,
    });
    if (approvalSignal?.aborted || !response.approved) {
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

  return {
    getContextWindow: () => contextWindow,
    handleElicitation,
    handlePermissionRequest,
    handleUpdate,
  };
};

export const streamAntigravityResponse = async (options) => {
  const {
    abortSignal,
    messages = [],
    model,
    modelSpeed,
    permissionMode = "ask",
    projectPath,
    projectReferencesPrompt,
    reasoningEffort,
    resumeSessionId = null,
    sessionContext = null,
    sessionHandoff = null,
    responseMessageMetadata,
    skillSlashCommand,
  } = options;

  return streamAgentTurn({
    abortSignal,
    label: "Antigravity",
    messages,
    model,
    modelSpeed,
    projectPath,
    provider: "antigravity",
    responseMessageMetadata,
    prepareAttachments: true,
    execute: async (turn, life, preparedAttachments) => {
      const approvalController = new AbortController();
      let client = null;
      let sessionId = null;
      let unregisterSession = null;
      let resolveCancelGrace = null;
      let cancelGraceTimer = null;

      life.defer(() => {
        if (cancelGraceTimer !== null) {
          clearTimeout(cancelGraceTimer);
          cancelGraceTimer = null;
        }
        unregisterSession?.();
        unregisterSession = null;
        approvalController.abort();
      });

      life.onAbort(() => {
        approvalController.abort();
        if (client && sessionId && !client.isClosed()) {
          client.notify("session/cancel", { sessionId });
        }
        if (cancelGraceTimer === null) {
          cancelGraceTimer = setTimeout(() => {
            cancelGraceTimer = null;
            resolveCancelGrace?.();
          }, CANCEL_GRACE_MS);
          cancelGraceTimer.unref?.();
        }
      });

      if (life.aborted) {
        return;
      }

      client = await getAntigravityAcpClient();
      if (life.aborted) {
        return;
      }

      const additionalDirectories = preparedAttachments?.directory
        ? [preparedAttachments.directory]
        : [];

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
            if (life.aborted) {
              return;
            }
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
          ...(additionalDirectories.length > 0
            ? { additionalDirectories }
            : {}),
        });
        if (life.aborted) {
          return;
        }
        sessionId = sessionState?.sessionId;
        if (!sessionId) {
          throw new Error("Antigravity did not return a session id.");
        }
        client.markKnownSession(sessionId);
      }

      // Report the session immediately so Dream records `remoteConversationId`
      // even if the user stops the turn mid-stream.
      turn.session(sessionId, {
        reason: freshReason,
        resumed,
      });

      const targetModeId = mapPermissionModeToAcpMode(permissionMode);
      if (sessionState?.modes?.currentModeId !== targetModeId) {
        await client.request("session/set_mode", {
          modeId: targetModeId,
          sessionId,
        });
        if (life.aborted) {
          return;
        }
      }

      const trimmedModel = typeof model === "string" ? model.trim() : "";
      if (
        trimmedModel &&
        sessionState?.models?.currentModelId !== trimmedModel
      ) {
        await client.request("session/set_model", {
          modelId: trimmedModel,
          sessionId,
        });
        if (life.aborted) {
          return;
        }
      }

      const effectiveEffort = resolveAntigravityEffort(model, reasoningEffort);
      if (effectiveEffort) {
        await client.request("session/set_config_option", {
          configId: "thought_level",
          sessionId,
          value: effectiveEffort,
        });
        if (life.aborted) {
          return;
        }
      }

      const finalPrompt = buildTurnPrompt({
        currentTurnAttachments: preparedAttachments?.promptText ?? null,
        form: {
          ...ANTIGRAVITY_PROMPT_FORM,
          bound: boundForContextWindow(
            resolveAntigravityContextWindow(model),
            ANTIGRAVITY_RECONSTRUCTED_PROMPT_BOUND,
          ),
        },
        messages,
        projectPath,
        projectReferencesPrompt,
        resumed,
        sessionContext,
        sessionHandoff,
        skillSlashCommand,
      });

      const promptBlocks = [
        { text: finalPrompt, type: "text" },
        ...extractLatestUserImageBlocks(messages),
      ];

      if (life.aborted) {
        return;
      }

      const bridge = createAntigravitySessionBridge({
        approvalSignal: approvalController.signal,
        permissionMode,
        projectPath,
        turn,
      });

      unregisterSession = client.registerSession(sessionId, {
        onElicitation: bridge.handleElicitation,
        onPermissionRequest: bridge.handlePermissionRequest,
        onUpdate: bridge.handleUpdate,
      });

      const cancelGracePromise = new Promise((resolve) => {
        resolveCancelGrace = () => resolve({ stopReason: "cancelled" });
      });

      const promptPromise = client.request(
        "session/prompt",
        { prompt: promptBlocks, sessionId },
        null,
      );
      // Avoid unhandled rejection if cancel grace resolves before a late error.
      promptPromise.catch(() => {});

      const promptResult = await Promise.race([
        promptPromise,
        cancelGracePromise,
      ]);

      const usage = normalizeAntigravityAcpUsage(promptResult?.usage);
      if (usage) {
        turn.usage(
          usage,
          bridge.getContextWindow() ?? resolveAntigravityContextWindow(model),
        );
      }
    },
  });
};
