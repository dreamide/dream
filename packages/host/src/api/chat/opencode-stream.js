// The OpenCode translator: OpenCode server events become calls on the agent
// turn. OpenCode names its own text and tool parts, so those ids are passed
// through and the turn ends each part when OpenCode does.

import { spawn } from "node:child_process";
import { getModelContextWindow } from "@dream/protocol/model-options.js";
import { getOrchestrationToolName } from "@dream/protocol/tool-call.js";
import { Agent } from "undici";
import { AcpConnection } from "../providers/acp-connection.js";
import { parseOpenCodeModel } from "../providers/generate-text.js";
import { openCodeCli, openCodeLaunch } from "../providers/opencode-cli.js";
import {
  createOpenCodeSession,
  openOpenCodeServer,
  resumeOpenCodeSession,
} from "../providers/opencode-server.js";
import { streamAcpResponse } from "./acp-stream.js";
import { streamAgentTurn } from "./agent-turn.js";
import { commandSessionError, formatAgentCommand } from "./command-dispatch.js";
import { formatStreamError } from "./errors.js";
import { toOpenCodeMcpConfig } from "./mcp-servers.js";
import { resolveOpenCodeDisabledTools } from "./opencode-tool-budget.js";
import {
  boundForContextWindow,
  buildTurnPrompt,
  chunkTextInput,
} from "./turn-prompt.js";

// The local prompt POST can stay silent for the entire turn, even while
// /event streams tool progress. The turn's abort signal ends that wait.
const promptDispatcher = new Agent({ headersTimeout: 0, bodyTimeout: 0 });

const OPENCODE_PROMPT_FORM = {
  label: "OpenCode",
  runtimeDescription:
    "You are running through the real OpenCode server with native project tools. Respect the active project root and complete the latest user request.",
};

const OPENCODE_WRITE_TOOL_NAMES = new Set([
  "apply-patch",
  "applypatch",
  "edit",
  "multi-edit",
  "multiedit",
  "notebook-edit",
  "notebookedit",
  "patch",
  "write",
  "write-file",
  "writefile",
]);
const OPENCODE_TODO_TOOL_NAMES = new Set([
  "todo",
  "todo-write",
  "todowrite",
  "todos",
  "update-plan",
  "update-todo",
  "update-todos",
  "updateplan",
  "updatetodo",
  "updatetodos",
]);

const GENERIC_ERRORS = new Set([
  "An unknown error occurred.",
  "An unexpected error occurred. Check the server console for details.",
]);

const getOpenCodeErrorDetail = (event) => {
  if (!event || typeof event !== "object") {
    return typeof event === "string" && event.trim() ? event.trim() : null;
  }

  const values = [
    event.error,
    event.properties?.error,
    event.properties?.info?.error,
    event.message,
    event,
  ];

  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }

    if (value && typeof value === "object") {
      const detail = formatStreamError(value);
      if (!GENERIC_ERRORS.has(detail)) {
        return detail;
      }
    }
  }

  return null;
};

const describeOpenCodeRequestError = ({
  error,
  fallbackDetail,
  model,
  sessionId,
}) => {
  const details = [
    formatStreamError(error),
    ...String(fallbackDetail ?? "").split(/\r?\n/),
  ]
    .map((detail) => detail.trim())
    .filter(
      (detail, index, values) =>
        detail &&
        !GENERIC_ERRORS.has(detail) &&
        values.indexOf(detail) === index,
    );
  const detail = details.join(" — ") || "OpenCode request failed.";

  if (!/\bfetch failed\b/i.test(detail)) {
    return detail;
  }

  const sessionDetail = sessionId ? ` Session: ${sessionId}.` : "";
  if (/\bECONNREFUSED\b[^\n]*(?:127\.0\.0\.1|localhost)/i.test(detail)) {
    return `OpenCode's local server stopped responding while running ${model}. Technical detail: ${detail}.${sessionDetail} Retry the request; if it repeats, run \`opencode debug paths\` and inspect the latest OpenCode log.`;
  }

  return `OpenCode could not complete a network request while running ${model}. Technical detail: ${detail}.${sessionDetail} No provider HTTP response was available; this usually means the connection was refused, reset, timed out, blocked by DNS/proxy/TLS, or the local OpenCode server exited. Retry the request; if it repeats, run \`opencode debug paths\` and inspect the latest OpenCode log.`;
};

// OpenCode turns a prompt's `tools` map into the session's permission rules,
// replacing the previous set only when the map is non-empty. A resumed session
// may still carry tools hidden by an earlier turn, so send a no-op deny for a
// name no tool uses to clear them.
const OPENCODE_TOOL_BUDGET_RESET = Object.freeze({
  "dream-tool-budget-reset": false,
});

const getOpenCodePermissionConfig = (permissionMode) => {
  const action = permissionMode === "full-access" ? "allow" : "ask";
  const permission = {
    "*": action,
    read:
      permissionMode === "full-access"
        ? "allow"
        : {
            "*": "allow",
            "*.env": "ask",
            "*.env.*": "ask",
            "*.env.example": "allow",
          },
    glob: "allow",
    grep: "allow",
    lsp: "allow",
    skill: "allow",
    todowrite: "allow",
    question: "allow",
    edit: permissionMode === "auto-accept-edits" ? "allow" : action,
    bash: action,
    webfetch: action,
    external_directory: action,
    doom_loop: action,
  };
  // Set the build agent explicitly too, since agent config overrides globals.
  return { permission, agent: { build: { permission } } };
};

export const getOpenCodeServerConfig = (permissionMode, mcpServers = []) => {
  const config = getOpenCodePermissionConfig(permissionMode);
  const mcp = toOpenCodeMcpConfig(mcpServers);
  return Object.keys(mcp).length > 0 ? { ...config, mcp } : config;
};

const extractOpenCodePartText = (part) => {
  if (
    (part?.type === "text" || part?.type === "reasoning") &&
    typeof part.text === "string"
  ) {
    return part.text;
  }

  return "";
};

const getOpenCodePartType = (part) =>
  part?.type === "reasoning" ? "reasoning" : "text";

const isLikelySubmittedOpenCodePrompt = (text, prompt) => {
  const normalizedText = typeof text === "string" ? text.trim() : "";
  const normalizedPrompt = typeof prompt === "string" ? prompt.trim() : "";

  if (!normalizedText) {
    return false;
  }

  if (normalizedText === normalizedPrompt) {
    return true;
  }

  return (
    normalizedText.startsWith("You are an expert coding copilot") &&
    normalizedText.includes("Conversation transcript:") &&
    normalizedText.includes("Continue the conversation naturally")
  );
};

const normalizeOpenCodeToolName = (toolName) =>
  String(toolName ?? "")
    .replace(/([a-z])([A-Z])/g, "$1-$2")
    .replace(/[\s_]+/g, "-")
    .toLowerCase();

const getFirstString = (...values) => {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }

  return null;
};

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isOpenCodeWriteToolPart = (part) =>
  part?.type === "tool" &&
  OPENCODE_WRITE_TOOL_NAMES.has(normalizeOpenCodeToolName(part.tool));

const isOpenCodeTodoToolPart = (part) =>
  part?.type === "tool" &&
  OPENCODE_TODO_TOOL_NAMES.has(
    normalizeOpenCodeToolName(part.tool ?? part.name),
  );

const createOpenCodePermissionInput = (permission) => ({
  callID: permission.callID ?? null,
  metadata: permission.metadata ?? {},
  pattern: permission.pattern ?? null,
  title: permission.title ?? "",
  type: permission.type ?? "",
});

const shouldAutoApproveOpenCodePermission = ({
  permissionMode,
  permission,
}) => {
  if (permissionMode === "full-access") {
    return true;
  }

  return permissionMode === "auto-accept-edits" && permission.type === "edit";
};

const replyToOpenCodePermission = async ({
  client,
  directory,
  permission,
  response,
}) => {
  await client.postSessionIdPermissionsPermissionId({
    body: { response },
    path: {
      id: permission.sessionID,
      permissionID: permission.id,
    },
    query: { directory },
  });
};

const getOpenCodeToolStateInput = (part) => {
  const input = part?.state?.input;
  return input && typeof input === "object" ? input : {};
};

export const getOpenCodeDreamToolName = (toolName) => {
  const orchestration = getOrchestrationToolName(toolName);
  if (orchestration) return orchestration;
  const normalized = normalizeOpenCodeToolName(toolName);

  if (
    normalized.includes("write") ||
    normalized.includes("edit") ||
    normalized.includes("patch")
  ) {
    return "writeFile";
  }

  if (normalized.includes("read")) {
    return "readFile";
  }

  if (
    normalized.includes("webfetch") ||
    normalized.includes("web-fetch") ||
    normalized.includes("web-search") ||
    normalized.includes("fetch")
  ) {
    return "webFetch";
  }

  if (
    normalized.includes("grep") ||
    normalized.includes("search") ||
    normalized.includes("glob") ||
    normalized.includes("find")
  ) {
    return "searchInFiles";
  }

  if (
    normalized.includes("list") ||
    normalized === "ls" ||
    normalized.includes("directory")
  ) {
    return "listFiles";
  }

  if (
    normalized.includes("bash") ||
    normalized.includes("command") ||
    normalized.includes("shell") ||
    normalized.includes("terminal") ||
    normalized.startsWith("run-")
  ) {
    return "runCommand";
  }

  if (normalized.includes("task") || normalized.includes("agent")) {
    return "agent";
  }

  if (
    normalized === "skill" ||
    normalized === "load-skill" ||
    normalized === "loadskill" ||
    normalized === "use-skill" ||
    normalized === "useskill" ||
    normalized === "invoke-skill" ||
    normalized === "invokeskill"
  ) {
    return "skill";
  }

  return "command";
};

const getOpenCodeDreamToolTitle = (dreamToolName) => {
  if (dreamToolName === "writeFile") return "File change";
  if (dreamToolName === "readFile") return "Read file";
  if (dreamToolName === "searchInFiles") return "Search";
  if (dreamToolName === "listFiles") return "List files";
  if (dreamToolName === "runCommand") return "Command";
  if (dreamToolName === "webFetch") return "Web fetch";
  if (dreamToolName === "agent") return "Agent";
  if (dreamToolName === "skill") return "Skill";
  return "Tool";
};

const normalizeOpenCodeToolInput = (dreamToolName, input) => {
  if (!isRecord(input)) {
    return {};
  }

  const path = getFirstString(
    input.path,
    input.filePath,
    input.file_path,
    input.filename,
    input.file,
  );
  const command = getFirstString(input.command, input.cmd, input.shellCommand);
  const query = getFirstString(input.query, input.pattern, input.search);
  const url = getFirstString(input.url, input.uri);

  if (dreamToolName === "readFile" || dreamToolName === "writeFile") {
    return {
      ...input,
      ...(path ? { filePath: path, path } : {}),
    };
  }

  if (dreamToolName === "runCommand") {
    return {
      ...input,
      ...(command ? { command } : {}),
    };
  }

  if (dreamToolName === "searchInFiles") {
    return {
      ...input,
      ...(query ? { pattern: query, query } : {}),
      ...(path ? { path } : {}),
    };
  }

  if (dreamToolName === "listFiles") {
    return {
      ...input,
      ...(path ? { directory: path, path } : {}),
      ...(query ? { pattern: query } : {}),
    };
  }

  if (dreamToolName === "webFetch") {
    return {
      ...input,
      ...(url ? { url } : {}),
    };
  }

  return input;
};

const getOpenCodeOutputText = (part) =>
  typeof part?.state?.output === "string" ? part.state.output : "";

const parseOpenCodeOutputLines = (output) =>
  output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

const normalizeOpenCodeToolOutput = (part, dreamToolName, input) => {
  const outputText = getOpenCodeOutputText(part);
  if (getOrchestrationToolName(dreamToolName)) return outputText;
  const baseOutput = {
    ...part.state.metadata,
    status: "completed",
    title: part.state.title ?? "",
  };

  if (dreamToolName === "readFile") {
    return {
      ...baseOutput,
      content: outputText,
      filePath: input.filePath ?? input.path,
      path: input.path ?? input.filePath,
    };
  }

  if (dreamToolName === "runCommand") {
    return {
      ...baseOutput,
      command: input.command,
      output: outputText,
    };
  }

  if (dreamToolName === "listFiles") {
    const files = parseOpenCodeOutputLines(outputText);
    return {
      ...baseOutput,
      count: files.length,
      files,
      output: outputText,
    };
  }

  if (dreamToolName === "webFetch") {
    return {
      ...baseOutput,
      text: outputText,
    };
  }

  if (dreamToolName === "searchInFiles") {
    return outputText;
  }

  return {
    ...baseOutput,
    output: outputText,
  };
};

const getOpenCodeToolOutput = (part) => {
  if (part?.state?.status === "completed") {
    return {
      ...part.state.metadata,
      output: part.state.output ?? "",
      status: "completed",
      title: part.state.title ?? "",
    };
  }

  if (part?.state?.status === "error") {
    return {
      error: part.state.error ?? "",
      status: "error",
    };
  }

  return null;
};

const getOpenCodeToolErrorText = (part) => {
  const error = part?.state?.error;
  if (typeof error === "string" && error.trim()) {
    return error;
  }

  if (error !== undefined && error !== null) {
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }

  return "OpenCode tool failed.";
};

const openCodeAcpAdapter = (systemPrompt) => ({
  label: "OpenCode",
  provider: "opencode",
  promptForm: { ...OPENCODE_PROMPT_FORM, systemPrompt },
  spawn: ({ cwd, permissionMode }) => {
    const child = spawn(openCodeLaunch.command, ["acp"], {
      cwd,
      env: {
        ...process.env,
        OPENCODE_CONFIG_CONTENT: JSON.stringify(
          getOpenCodePermissionConfig(permissionMode),
        ),
      },
      shell: openCodeLaunch.shell,
      windowsHide: true,
    });
    return new AcpConnection(child, "OpenCode");
  },
  // OpenCode uses the CLI's existing login.
  authenticate: () => {},
  configureSession: async (connection, { model, sessionId }) => {
    parseOpenCodeModel(model);
    // OpenCode 2 uses config options instead of ACP's session/set_model.
    await connection.request("session/set_config_option", {
      sessionId,
      configId: "model",
      value: model,
    });
  },
  getUsage: ({ usage }) =>
    usage && {
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cachedReadTokens,
      reasoningTokens: usage.thoughtTokens,
    },
});

export const streamOpenCodeResponse = async (options) =>
  (await openCodeCli()).chat === "acp"
    ? streamAcpResponse({
        ...options,
        adapter: openCodeAcpAdapter(options.systemPrompt),
      })
    : streamOpenCodeSdkResponse(options);

const streamOpenCodeSdkResponse = ({
  abortSignal,
  permissionMode,
  mcpServers = [],
  messages,
  model,
  modelSpeed,
  chatPrompt,
  projectReferencesPrompt,
  projectPath,
  resumeSessionId = null,
  sessionHandoff = null,
  responseMessageMetadata,
  systemPrompt,
  agentCommand = null,
}) =>
  streamAgentTurn({
    abortSignal,
    label: "OpenCode",
    messages,
    model,
    modelSpeed,
    projectPath,
    provider: "opencode",
    responseMessageMetadata,
    prepareAttachments: true,
    execute: (turn, life, preparedAttachments) => {
      let textPartIndex = 0;
      let activeSessionId = null;
      let activeCompactionId = null;
      let submittedPrompt = "";
      const permissionIds = new Set();
      const streamedTextByPartId = new Map();
      // Prose part kinds by id, so a `message.part.delta` (which names only
      // the part) is written as text or reasoning.
      const proseTypeByPartId = new Map();
      const messageRoleById = new Map();
      const pendingPartEventsByMessageId = new Map();
      let hasWrittenText = false;
      /** The turn's OpenCode server (providers/opencode-server.js). */
      let server = null;
      // Aborted when the turn ends: stops the server's start, the event
      // stream and any request in flight.
      const serverAbortController = new AbortController();
      life.defer(() => serverAbortController.abort());

      const fail = (error) => {
        life.fail(
          new Error(
            describeOpenCodeRequestError({
              error,
              model,
              sessionId: activeSessionId,
            }),
          ),
        );
      };

      const writeText = (text, idHint, type = "text", end = false) => {
        if (!text || life.ended || life.aborted || turn.textLimited) {
          return;
        }
        const id = idHint || `opencode-${type}-${++textPartIndex}`;
        if (turn.hasEndedText(id, type)) {
          return;
        }

        if (type === "reasoning") {
          turn.reasoning(text, id);
        } else {
          turn.text(text, id);
        }
        hasWrittenText = true;

        if (end) {
          turn.endText(id, type);
        }

        if (turn.textLimited) {
          life.done();
        }
      };

      const isOpenCodePartFinished = (part) =>
        typeof part?.time?.end === "number" ||
        (part?.type === "tool" &&
          (part.state?.status === "completed" ||
            part.state?.status === "error"));

      const getOpenCodeMessageId = (part) =>
        typeof part?.messageID === "string" && part.messageID.trim()
          ? part.messageID
          : null;

      const queuePendingPartEvent = (messageId, event) => {
        const pendingEvents = pendingPartEventsByMessageId.get(messageId);
        if (pendingEvents) {
          pendingEvents.push(event);
          return;
        }

        pendingPartEventsByMessageId.set(messageId, [event]);
      };

      const handleMessageUpdated = async (message) => {
        if (
          !message ||
          message.sessionID !== activeSessionId ||
          typeof message.id !== "string"
        ) {
          return;
        }

        if (message.role !== "assistant" && message.role !== "user") {
          return;
        }

        messageRoleById.set(message.id, message.role);

        if (message.role === "assistant" && message.error) {
          fail(
            new Error(
              getOpenCodeErrorDetail(message.error) ||
                "OpenCode session failed.",
            ),
          );
          return;
        }

        const pendingEvents = pendingPartEventsByMessageId.get(message.id);
        if (!pendingEvents) {
          return;
        }

        pendingPartEventsByMessageId.delete(message.id);
        for (const pendingEvent of pendingEvents) {
          await handleEvent(pendingEvent);
        }
      };

      // Whether a part event of `messageId` belongs to the answer: false for
      // the user's echoed message, and queued (also false) until OpenCode
      // says whose message it is.
      const isAssistantPartEvent = (messageId, event) => {
        if (!messageId) {
          return true;
        }
        const role = messageRoleById.get(messageId);
        if (!role) {
          queuePendingPartEvent(messageId, event);
          return false;
        }
        return role === "assistant";
      };

      // OpenCode 1.19+ streams prose as `message.part.delta` events, sending
      // the part's full text only once it ends.
      const handleMessagePartDelta = (event) => {
        const delta = event.properties;
        if (
          delta?.sessionID !== activeSessionId ||
          delta.field !== "text" ||
          typeof delta.delta !== "string" ||
          typeof delta.partID !== "string"
        ) {
          return;
        }
        const messageId =
          typeof delta.messageID === "string" && delta.messageID.trim()
            ? delta.messageID
            : null;
        if (!isAssistantPartEvent(messageId, event)) {
          return;
        }
        const type = proseTypeByPartId.get(delta.partID);
        if (!type) {
          return;
        }
        streamedTextByPartId.set(
          delta.partID,
          (streamedTextByPartId.get(delta.partID) ?? "") + delta.delta,
        );
        writeText(delta.delta, delta.partID, type);
      };

      // Writes what the streamed events have not shown of a finished part.
      const writeRemainingPartText = (part, prompt) => {
        const text = extractOpenCodePartText(part);
        if (!text || isLikelySubmittedOpenCodePrompt(text, prompt)) {
          return;
        }
        const id = part.id || `opencode-part-${++textPartIndex}`;
        const type = getOpenCodePartType(part);
        const previousText = streamedTextByPartId.get(id) ?? "";
        streamedTextByPartId.set(id, text);
        if (previousText !== text) {
          writeText(
            text.startsWith(previousText)
              ? text.slice(previousText.length)
              : text,
            id,
            type,
          );
        }
        turn.endText(id, type);
      };

      const handleWriteToolPart = (part) => {
        if (!isOpenCodeWriteToolPart(part)) {
          return false;
        }

        const toolCallId = part.callID || part.id;
        if (!toolCallId) {
          return true;
        }
        turn.toolStart({
          input: {
            ...getOpenCodeToolStateInput(part),
            title: part.state?.title ?? null,
            tool: part.tool ?? null,
          },
          title: "File change",
          toolCallId,
          toolName: "writeFile",
        });

        const output = getOpenCodeToolOutput(part);
        if (output) {
          if (part.state?.status === "error") {
            turn.toolError(toolCallId, getOpenCodeToolErrorText(part));
            return true;
          }
          turn.toolOutput(toolCallId, output);
        }

        return true;
      };

      const handleGenericToolPart = (part) => {
        if (part?.type !== "tool") {
          return false;
        }

        const toolCallId = part.callID || part.id;
        if (!toolCallId) {
          return false;
        }

        const dreamToolName = getOpenCodeDreamToolName(part.tool ?? part.name);
        const input = normalizeOpenCodeToolInput(
          dreamToolName,
          getOpenCodeToolStateInput(part),
        );
        turn.toolStart({
          input,
          title: part.state?.title ?? getOpenCodeDreamToolTitle(dreamToolName),
          toolCallId,
          toolName: dreamToolName,
        });

        if (part.state?.status === "error") {
          turn.toolError(toolCallId, getOpenCodeToolErrorText(part));
        } else if (part.state?.status === "completed") {
          turn.toolOutput(
            toolCallId,
            normalizeOpenCodeToolOutput(part, dreamToolName, input),
          );
        }

        return true;
      };

      const handleTodoToolPart = (part) => {
        if (!isOpenCodeTodoToolPart(part)) {
          return false;
        }

        return (
          turn.todos(part.state?.input) ||
          turn.todos(part.state?.structured) ||
          turn.todos(part.state?.metadata) ||
          turn.todos(part.metadata) ||
          turn.todos(part.state?.output)
        );
      };

      const handlePermission = async (permission) => {
        if (
          !permission?.id ||
          permissionIds.has(permission.id) ||
          permission.sessionID !== activeSessionId
        ) {
          return;
        }

        permissionIds.add(permission.id);

        if (
          shouldAutoApproveOpenCodePermission({
            permissionMode,
            permission,
          })
        ) {
          await replyToOpenCodePermission({
            client: server.client,
            directory: projectPath,
            permission,
            response: "once",
          });
          return;
        }

        const input = createOpenCodePermissionInput(permission);
        const toolName = permission.type || "permission";
        const approval = await turn.approval({
          input,
          request: { input, toolName },
          title: permission.title || "OpenCode permission",
          toolCallId:
            permission.callID || `opencode-permission-${permission.id}`,
          toolName,
        });

        await replyToOpenCodePermission({
          client: server.client,
          directory: projectPath,
          permission,
          response: approval.approved
            ? approval.scope === "session"
              ? "always"
              : "once"
            : "reject",
        });
      };

      const handleMessagePartUpdated = async (event) => {
        if (!event || typeof event !== "object") {
          return;
        }

        const part = event.properties?.part;
        if (part?.sessionID !== activeSessionId) {
          return;
        }

        if (part.type === "compaction") {
          activeCompactionId = part.id;
          turn.compaction(part.id, "compacting");
          return;
        }

        if (!isAssistantPartEvent(getOpenCodeMessageId(part), event)) {
          return;
        }

        if (part.type === "text" || part.type === "reasoning") {
          proseTypeByPartId.set(part.id, getOpenCodePartType(part));
        }

        if (
          handleTodoToolPart(part) ||
          handleWriteToolPart(part) ||
          handleGenericToolPart(part)
        ) {
          return;
        }

        const text = extractOpenCodePartText(part);
        if (!text) {
          return;
        }

        if (isLikelySubmittedOpenCodePrompt(text, submittedPrompt)) {
          return;
        }

        const id = part.id || `opencode-part-${++textPartIndex}`;
        const type = getOpenCodePartType(part);
        if (typeof event.properties?.delta === "string") {
          streamedTextByPartId.set(id, text);
          writeText(event.properties.delta, id, type);
          if (isOpenCodePartFinished(part)) {
            turn.endText(id, type);
          }
          return;
        }

        const previousText = streamedTextByPartId.get(id) ?? "";
        if (previousText === text) {
          if (isOpenCodePartFinished(part)) {
            turn.endText(id, type);
          }
          return;
        }

        streamedTextByPartId.set(id, text);
        writeText(
          text.startsWith(previousText)
            ? text.slice(previousText.length)
            : text,
          id,
          type,
        );
        if (isOpenCodePartFinished(part)) {
          turn.endText(id, type);
        }
      };

      const handleEvent = async (event) => {
        if (!event || typeof event !== "object") {
          return;
        }

        if (event.type === "session.error") {
          if (event.properties?.sessionID === activeSessionId) {
            fail(
              new Error(
                getOpenCodeErrorDetail(event) || "OpenCode session failed.",
              ),
            );
          }
          return;
        }

        if (event.type === "message.updated") {
          await handleMessageUpdated(event.properties?.info);
          return;
        }

        if (event.type === "permission.updated") {
          await handlePermission(event.properties);
          return;
        }

        if (
          event.type === "session.compacted" &&
          event.properties?.sessionID === activeSessionId &&
          activeCompactionId
        ) {
          turn.compaction(activeCompactionId, "compacted");
          activeCompactionId = null;
          return;
        }

        if (event.type === "message.part.updated") {
          await handleMessagePartUpdated(event);
          return;
        }

        if (event.type === "message.part.delta") {
          handleMessagePartDelta(event);
        }
      };

      // Stop ends the turn at once; closing the server stops OpenCode.
      life.onAbort(() => life.done());

      void (async () => {
        if (life.ended) return;
        const { modelID, providerID } = parseOpenCodeModel(model);
        server = await openOpenCodeServer({
          config: getOpenCodeServerConfig(permissionMode, mcpServers),
          signal: serverAbortController.signal,
        });
        // Closed when the turn ends, or at once if it ended while the
        // server started.
        life.defer(() => {
          serverAbortController.abort();
          server.close();
        });
        if (life.ended) return;

        // Starts now so MCP tool listing overlaps session setup.
        const disabledToolsPromise = resolveOpenCodeDisabledTools({
          client: server.client,
          directory: projectPath,
          preferredServers: Object.keys(toOpenCodeMcpConfig(mcpServers)),
          signal: serverAbortController.signal,
        });

        let resumed = false;
        let freshReason = null;
        const signal = serverAbortController.signal;
        if (resumeSessionId) {
          const resume = await resumeOpenCodeSession(server.client, {
            directory: projectPath,
            sessionId: resumeSessionId,
            signal,
          });
          if (resume.resumed) {
            activeSessionId = resumeSessionId;
            resumed = true;
          } else {
            freshReason = resume.reason;
          }
        }
        activeSessionId ??= await createOpenCodeSession(server.client, {
          agent: "build",
          directory: projectPath,
          model: { modelID, providerID },
          signal,
        });

        turn.session(activeSessionId, { resumed, reason: freshReason });
        const sessionError =
          agentCommand && commandSessionError({ messages, resumed });
        if (sessionError) throw sessionError;
        const prompt = agentCommand
          ? formatAgentCommand(agentCommand)
          : buildTurnPrompt({
              currentTurnAttachments: preparedAttachments?.promptText ?? null,
              form: {
                ...OPENCODE_PROMPT_FORM,
                bound: boundForContextWindow(
                  model ? getModelContextWindow(model) : undefined,
                ),
                systemPrompt,
              },
              messages,
              projectPath,
              chatPrompt,
              projectReferencesPrompt,
              resumed,
              sessionHandoff,
            });
        submittedPrompt = prompt;

        const events = await server.client.event.subscribe({
          query: { directory: projectPath },
          signal: serverAbortController.signal,
          sseMaxRetryAttempts: 0,
          onSseError: (error) => {
            if (!life.ended && !serverAbortController.signal.aborted) {
              fail(error);
            }
          },
        });

        const eventsPromise = (async () => {
          for await (const event of events.stream) {
            if (life.ended || life.aborted) {
              return;
            }
            await handleEvent(event);
          }
          if (!life.ended && !serverAbortController.signal.aborted) {
            fail(
              new Error(
                "OpenCode's event stream closed before the turn completed.",
              ),
            );
          }
        })().catch((error) => {
          if (
            !life.ended &&
            !life.aborted &&
            !serverAbortController.signal.aborted
          ) {
            fail(error);
          }
        });

        const disabledTools = await disabledToolsPromise;
        const promptTools =
          Object.keys(disabledTools).length > 0
            ? disabledTools
            : resumed
              ? OPENCODE_TOOL_BUDGET_RESET
              : undefined;

        const request = {
          fetch: (request) => fetch(request, { dispatcher: promptDispatcher }),
          path: { id: activeSessionId },
          query: { directory: projectPath },
          signal: serverAbortController.signal,
        };
        // An Agent command goes to OpenCode's command endpoint, which expands
        // the command's template itself; its answer is a prompt's.
        const promptResult = agentCommand
          ? await server.client.session.command({
              ...request,
              body: {
                agent: "build",
                arguments: agentCommand.arguments,
                command: agentCommand.name,
                model: `${providerID}/${modelID}`,
              },
            })
          : await server.client.session.prompt({
              ...request,
              body: {
                agent: "build",
                ...(promptTools ? { tools: promptTools } : {}),
                model: {
                  modelID,
                  providerID,
                },
                parts: chunkTextInput(prompt).map((text) => ({
                  text,
                  type: "text",
                })),
              },
            });

        const promptError = getOpenCodeErrorDetail(
          promptResult.error ?? promptResult.data?.info?.error,
        );
        if (promptError) {
          throw new Error(promptError);
        }

        if (life.ended || life.aborted) {
          return;
        }

        // The prompt can answer before the events carrying the end of its
        // last parts are read, and the event stream stops below; the answer's
        // parts hold the full text, so write what has not streamed.
        for (const part of promptResult.data?.parts ?? []) {
          writeRemainingPartText(part, prompt);
        }

        if (!hasWrittenText && !turn.textLimited) {
          throw new Error(
            "OpenCode completed without returning assistant text.",
          );
        }

        serverAbortController.abort();
        await eventsPromise;
        life.done();
      })().catch(fail);
      return life.settled;
    },
  });
