// The ACP (Agent Client Protocol) translator: one implementation for every
// provider that speaks ACP, with the provider-specific policy behind the
// `adapter` seam (Grok today). ACP session updates become calls
// on the agent turn.
import path from "node:path";
import { getModelContextWindow } from "@dream/protocol/model-options.js";
import {
  getOrchestrationToolName,
  isBotMemoryToolName,
} from "@dream/protocol/tool-call.js";
import { streamAgentTurn } from "./agent-turn.js";
import { commandSessionError, formatAgentCommand } from "./command-dispatch.js";
import { toAcpMcpServers } from "./mcp-servers.js";
import { boundForContextWindow, buildTurnPrompt } from "./turn-prompt.js";

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const getFirstString = (...values) => {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
};

export const getDreamToolName = (toolCall) => {
  const kind = String(toolCall?.kind ?? "").toLowerCase();
  const title = String(toolCall?.title ?? "").toLowerCase();
  const orchestration = getOrchestrationToolName(title);
  if (orchestration) return orchestration;

  if (["edit", "delete", "move"].includes(kind)) return "writeFile";
  if (kind === "read") return "readFile";
  if (kind === "search") return "searchInFiles";
  if (kind === "execute") return "runCommand";
  if (kind === "fetch") return "webFetch";
  if (kind === "skill" || title === "skill") return "skill";
  if (title.includes("todo") || title.includes("plan")) return "command";
  return "command";
};

export const normalizeToolInput = (toolName, toolCall) => {
  const rawInput = isRecord(toolCall?.rawInput) ? toolCall.rawInput : {};
  const firstLocation = Array.isArray(toolCall?.locations)
    ? toolCall.locations[0]
    : null;
  const path = getFirstString(
    rawInput.path,
    rawInput.filePath,
    rawInput.file_path,
    firstLocation?.path,
  );
  const command = getFirstString(
    rawInput.command,
    rawInput.cmd,
    rawInput.shellCommand,
  );

  return {
    ...rawInput,
    ...(path ? { filePath: path, path } : {}),
    ...(toolName === "runCommand" && command ? { command } : {}),
  };
};

const extractToolOutput = (toolCall) => {
  if (toolCall?.rawOutput !== undefined) return toolCall.rawOutput;
  if (!Array.isArray(toolCall?.content)) return null;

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
  return parts;
};

export const choosePermissionOption = (options, approved, scope) => {
  const preferredKinds = approved
    ? scope === "session"
      ? ["allow_always", "allow_once"]
      : ["allow_once", "allow_always"]
    : scope === "session"
      ? ["reject_always", "reject_once"]
      : ["reject_once", "reject_always"];

  for (const kind of preferredKinds) {
    const option = options.find(
      (entry) => entry?.kind?.replaceAll("-", "_") === kind,
    );
    if (option?.optionId) return option.optionId;
  }
  return null;
};

// Only grant edit requests with known paths inside the active workspace.
const isWorkspaceEdit = (toolCall, projectPath) => {
  if (toolCall.toolName !== "writeFile") return false;
  const paths = [
    ...(toolCall.locations ?? []).map((location) => location.path),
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

export const streamAcpResponse = ({
  adapter,
  modelSpeed = "standard",
  abortSignal,
  permissionMode,
  mcpServers = [],
  messages,
  model,
  projectReferencesPrompt,
  projectPath,
  reasoningEffort,
  resumeSessionId = null,
  sessionContext = null,
  sessionHandoff = null,
  responseMessageMetadata,
  skillSlashCommand,
  agentCommand = null,
}) => {
  const { provider, label } = adapter;
  const acpMcpServers = toAcpMcpServers(mcpServers);

  return streamAgentTurn({
    abortSignal,
    label,
    messages,
    model,
    modelSpeed,
    projectPath,
    provider,
    responseMessageMetadata,
    prepareAttachments: true,
    execute: async (turn, life, preparedAttachments) => {
      let connection = null;
      let sessionId = null;
      let loadingSession = false;
      let loadedSession = false;
      let sessionState;
      const approvalController = new AbortController();
      const toolCalls = new Map();

      const ensureToolStarted = (toolCall) => {
        const toolCallId = toolCall?.toolCallId;
        if (!toolCallId) return null;
        const previous = toolCalls.get(toolCallId) ?? {};
        const merged = { ...previous, ...toolCall };
        toolCalls.set(toolCallId, merged);
        merged.toolName = getDreamToolName(merged);
        merged.input = normalizeToolInput(merged.toolName, merged);
        if (!previous.started) {
          turn.toolStart({
            input: merged.input,
            title: merged.title || `${label} tool`,
            toolCallId,
            toolName: merged.toolName,
          });
          merged.started = true;
        }
        return merged;
      };

      const handleToolUpdate = (toolCall) => {
        const merged = ensureToolStarted(toolCall);
        if (!merged?.toolCallId) return;
        if (merged.status === "failed") {
          turn.toolError(
            merged.toolCallId,
            getFirstString(merged.rawOutput?.message, merged.rawOutput) ||
              `${merged.title || `${label} tool`} failed.`,
          );
          return;
        }
        if (merged.status === "completed") {
          turn.toolOutput(merged.toolCallId, extractToolOutput(merged));
        }
      };

      const handleSessionUpdate = (params) => {
        if (loadingSession || params?.sessionId !== sessionId) return;
        const update = params?.update;
        if (!isRecord(update)) return;

        if (update.sessionUpdate === "agent_message_chunk") {
          turn.text(update.content?.text);
          return;
        }
        if (update.sessionUpdate === "agent_thought_chunk") {
          turn.reasoning(update.content?.text);
          return;
        }
        if (update.sessionUpdate === "plan") {
          turn.todos(update.entries);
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
        if (
          approvalController.signal.aborted ||
          loadingSession ||
          params?.sessionId !== sessionId
        ) {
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
          signal: approvalController.signal,
          title: toolCall.title || `${label} tool`,
          toolCallId,
          toolName: toolCall.toolName,
        });

        if (life.aborted) {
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

      // When the turn ends: pending approvals are cancelled, then the
      // connection (and its agent process) is closed.
      life.defer(() => connection?.close());
      life.defer(() => approvalController.abort());

      // Stop cancels the session's prompt and closes the connection 250 ms
      // later if the agent has not answered; before a session exists it
      // closes the connection at once. The turn ends when the request in
      // flight returns or fails, and each step checks for Stop before the
      // next one.
      life.onAbort(() => {
        approvalController.abort();
        if (!connection) return;
        if (sessionId) {
          connection.notify("session/cancel", { sessionId });
          setTimeout(() => connection?.close(), 250);
          return;
        }
        connection.close();
      });

      if (life.aborted) return;
      connection = await adapter.spawn({
        permissionMode,
        cwd: projectPath,
        model,
        reasoningEffort,
      });
      if (life.aborted) return;
      connection.onNotification = (method, params) => {
        if (method === "session/update") handleSessionUpdate(params);
      };
      connection.onRequest = (method, params) => {
        if (method === "session/request_permission") {
          return handlePermissionRequest(params);
        }
        return (
          adapter.onRequest?.({
            method,
            params,
            sessionId,
            signal: approvalController.signal,
            turn,
          }) ??
          Promise.reject(
            new Error(`Unsupported ${label} ACP request: ${method}`),
          )
        );
      };

      const initializeResult = await connection.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "dream", version: "1" },
      });
      if (life.aborted) return;
      await adapter.authenticate(connection, initializeResult);
      if (life.aborted) return;

      let freshReason = null;
      if (
        resumeSessionId &&
        !initializeResult?.agentCapabilities?.loadSession
      ) {
        freshReason = `${label} cannot load a saved session.`;
      } else if (resumeSessionId) {
        sessionId = resumeSessionId;
        loadingSession = true;
        try {
          sessionState = await connection.request(
            "session/load",
            { cwd: projectPath, mcpServers: acpMcpServers, sessionId },
            60_000,
          );
          if (life.aborted) return;
          loadedSession = true;
        } catch (error) {
          sessionId = null;
          freshReason = `${label} could not load the saved session: ${
            error instanceof Error ? error.message : String(error)
          }`;
        } finally {
          loadingSession = false;
        }
      }

      if (!sessionId) {
        const session = await connection.request("session/new", {
          cwd: projectPath,
          mcpServers: acpMcpServers,
        });
        if (life.aborted) return;
        sessionId = session?.sessionId;
        sessionState = session;
      }
      if (!sessionId) {
        throw new Error(`${label} did not return a session id.`);
      }

      await adapter.configureSession?.(connection, {
        sessionId,
        sessionState,
        model,
        permissionMode,
      });
      if (life.aborted) return;

      turn.session(sessionId, {
        resumed: loadedSession,
        reason: freshReason,
      });

      const sessionError =
        agentCommand &&
        commandSessionError({ messages, resumed: loadedSession });
      if (sessionError) throw sessionError;

      const adapterContextWindow = adapter.getContextWindow?.(
        initializeResult,
        model,
      );
      const promptContextWindow =
        adapterContextWindow ??
        (model ? getModelContextWindow(model) : undefined);

      // An Agent command is the bare `/name args`, which the agent runs only
      // when it is the whole prompt. A `$skill` mention becomes the agent's
      // own `/name` slash command, which it only recognizes at the start of
      // the prompt.
      const prompt = agentCommand
        ? formatAgentCommand(agentCommand)
        : buildTurnPrompt({
            currentTurnAttachments: preparedAttachments?.promptText ?? null,
            form: {
              bound: boundForContextWindow(promptContextWindow),
              label,
              runtimeDescription: `You are ${label} running inside the Dream desktop IDE with native project tools.`,
              systemPrompt:
                "Complete the user's request using the active project when relevant.",
            },
            messages,
            projectPath,
            projectReferencesPrompt,
            resumed: loadedSession,
            sessionContext,
            sessionHandoff,
            skillSlashCommand,
          });

      const promptResult = await connection.request(
        "session/prompt",
        { prompt: [{ text: prompt, type: "text" }], sessionId },
        30 * 60_000,
      );
      turn.usage(adapter.getUsage?.(promptResult), adapterContextWindow);
    },
  });
};
