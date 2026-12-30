// The ACP (Agent Client Protocol) translator: one implementation for every
// provider that speaks ACP (Grok Build, OpenCode 2 and Antigravity), with per-provider
// policy behind the `adapter` seam. ACP session updates, permission requests,
// and custom requests become calls on the agent turn.
import path from "node:path";
import { getModelContextWindow } from "@dream/protocol/model-options.js";
import {
  getOrchestrationToolName,
  getToolKindForName,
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

const toFiniteNumber = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

export const getDreamToolName = (toolCall) => {
  const kind = String(toolCall?.kind ?? "").toLowerCase();
  const title = String(toolCall?.title ?? "").toLowerCase();
  const orchestration = getOrchestrationToolName(title);
  if (orchestration) return orchestration;

  // Grok Build retitles its image tools once they run; this name stays.
  const nativeName = toolCall?._meta?.["x.ai/tool"]?.name;
  for (const name of [nativeName, title]) {
    if (getToolKindForName(name) === "image") return name;
  }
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
  const filePath = getFirstString(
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
    ...(filePath ? { filePath, path: filePath } : {}),
    ...(toolName === "runCommand" && command ? { command } : {}),
  };
};

/** Flattens ACP `content` text and diff entries into Dream's tool output shape. */
export const flattenAcpContent = (content) => {
  if (!Array.isArray(content)) return null;
  const parts = content.flatMap((entry) => {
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
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0] : parts;
};

const extractToolOutput = (toolCall) => {
  if (toolCall?.rawOutput !== undefined) return toolCall.rawOutput;
  return flattenAcpContent(toolCall?.content) ?? [];
};

const extractToolError = (toolCall, _toolName, label) =>
  getFirstString(toolCall?.rawOutput?.message, toolCall?.rawOutput) ||
  `${toolCall?.title || `${label} tool`} failed.`;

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

/** True when `toolCall` only touches known paths inside `projectPath`. */
export const isWorkspaceEditPath = (toolCall, projectPath) => {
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

const defaultIsWorkspaceEdit = (toolCall, projectPath) =>
  toolCall.toolName === "writeFile" &&
  isWorkspaceEditPath(toolCall, projectPath);

/**
 * Translates ACP `session/update` notifications and `session/request_permission`
 * requests onto an Agent turn using `adapter`'s policy hooks.
 */
export const createAcpSessionBridge = ({
  adapter,
  approvalSignal,
  isAborted = () => Boolean(approvalSignal?.aborted),
  isActiveSession = () => true,
  permissionMode = "ask",
  projectPath,
  turn,
}) => {
  const { label } = adapter;
  const resolveToolName = adapter.getToolName ?? getDreamToolName;
  const resolveToolInput = adapter.normalizeToolInput ?? normalizeToolInput;
  const resolveToolOutput = adapter.extractToolOutput ?? extractToolOutput;
  const resolveToolError =
    adapter.extractToolError ??
    ((toolCall, toolName) => extractToolError(toolCall, toolName, label));
  const shouldEmitTool = adapter.shouldEmitTool ?? (() => true);
  const checkWorkspaceEdit = adapter.isWorkspaceEdit ?? defaultIsWorkspaceEdit;
  const errorStatuses = adapter.errorToolStatuses ?? ["failed"];

  const toolCalls = new Map();
  let dynamicContextWindow;

  const ensureToolStarted = (toolCall) => {
    const toolCallId = toolCall?.toolCallId;
    if (!toolCallId) return null;
    const previous = toolCalls.get(toolCallId) ?? {};
    const merged = { ...previous, ...toolCall };
    toolCalls.set(toolCallId, merged);
    merged.toolName = resolveToolName(merged);
    merged.input = resolveToolInput(merged.toolName, merged);
    if (!previous.started && shouldEmitTool(merged, merged.toolName)) {
      turn.toolStart({
        input: merged.input,
        title:
          merged.title || adapter.defaultToolTitle?.(merged) || `${label} tool`,
        toolCallId,
        toolName: merged.toolName,
      });
      merged.started = true;
    }
    adapter.onToolUpdate?.(turn, merged);
    return merged;
  };

  const handleToolUpdate = (toolCall) => {
    const merged = ensureToolStarted(toolCall);
    if (!merged?.toolCallId || !shouldEmitTool(merged, merged.toolName)) return;
    const status = String(merged.status ?? "").toLowerCase();
    if (errorStatuses.includes(status)) {
      turn.toolError(
        merged.toolCallId,
        resolveToolError(merged, merged.toolName),
      );
      return;
    }
    if (status === "completed") {
      const output = resolveToolOutput(merged, merged.toolName);
      if (
        getToolKindForName(merged.toolName) === "image" &&
        typeof output?.path === "string"
      ) {
        turn.imageOutput(merged.toolCallId, {
          ...output,
          prompt: merged.input?.prompt ?? null,
        });
        return;
      }
      turn.toolOutput(merged.toolCallId, output);
    }
  };

  const handleUpdate = (params) => {
    if (!isActiveSession(params)) return;
    const update = params?.update;
    if (!isRecord(update)) return;

    if (update.sessionUpdate === "agent_message_chunk") {
      const text = update.content?.text;
      if (typeof text === "string" && text.length > 0) turn.text(text);
      return;
    }
    if (update.sessionUpdate === "agent_thought_chunk") {
      const thought = update.content?.text;
      if (typeof thought === "string" && thought.length > 0)
        turn.reasoning(thought);
      return;
    }
    if (update.sessionUpdate === "plan") {
      turn.todos(update.entries);
      return;
    }
    if (update.sessionUpdate === "usage_update") {
      const size = toFiniteNumber(update.size);
      if (size && size > 0) dynamicContextWindow = size;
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
    if (approvalSignal?.aborted || !isActiveSession(params)) {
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
      (permissionMode === "auto-accept-edits" &&
        checkWorkspaceEdit(toolCall, projectPath));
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
      title:
        toolCall.title ||
        adapter.defaultToolTitle?.(toolCall) ||
        `${label} tool`,
      toolCallId,
      toolName: toolCall.toolName,
    });

    if (isAborted()) {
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

  return {
    getContextWindow: () => dynamicContextWindow,
    handlePermissionRequest,
    handleUpdate,
  };
};

export const streamAcpResponse = ({
  adapter,
  modelSpeed = "standard",
  abortSignal,
  permissionMode,
  mcpServers = [],
  messages,
  model,
  chatPrompt,
  projectReferencesPrompt,
  projectPath,
  reasoningEffort,
  resumeSessionId = null,
  sessionHandoff = null,
  responseMessageMetadata,
  skillSlashCommand,
  agentCommand = null,
}) => {
  const { provider, label } = adapter;
  const acpMcpServers = toAcpMcpServers(mcpServers);

  const buildPromptBlocks = (
    preparedAttachments,
    loadedSession,
    adapterContextWindow,
  ) => {
    const promptContextWindow =
      adapterContextWindow ??
      (model ? getModelContextWindow(model) : undefined);

    const promptForm = adapter.promptForm ?? {
      label,
      runtimeDescription: `You are ${label} running inside the Dream desktop IDE with native project tools.`,
      systemPrompt:
        "Complete the user's request using the active project when relevant.",
    };

    const prompt = agentCommand
      ? formatAgentCommand(agentCommand)
      : buildTurnPrompt({
          currentTurnAttachments: preparedAttachments?.promptText ?? null,
          form: {
            ...promptForm,
            bound: boundForContextWindow(promptContextWindow, promptForm.bound),
          },
          messages,
          projectPath,
          chatPrompt,
          projectReferencesPrompt,
          resumed: loadedSession,
          sessionHandoff,
          skillSlashCommand,
        });

    return adapter.buildPromptBlocks
      ? adapter.buildPromptBlocks({ messages, prompt })
      : [{ text: prompt, type: "text" }];
  };

  // Keep the live connection and session id visible to cancellation even
  // while the provider is still loading history or configuring the turn.
  const execute = async (turn, life, preparedAttachments) => {
    let connection = null;
    let sessionId = null;
    let loadingSession = false;
    let loadedSession = false;
    let sessionState;
    let initializeResult = null;
    let unregisterSession = null;
    let resolveCancelGrace = null;
    let cancelGraceTimer = null;
    const approvalController = new AbortController();

    const bridge = createAcpSessionBridge({
      adapter,
      approvalSignal: approvalController.signal,
      isAborted: () => life.aborted || approvalController.signal.aborted,
      isActiveSession: (params) =>
        !loadingSession && params?.sessionId === sessionId,
      permissionMode,
      projectPath,
      turn,
    });

    const handleRequest = (method, params) => {
      if (method === "session/request_permission") {
        return bridge.handlePermissionRequest(params);
      }
      return (
        adapter.onRequest?.({
          method,
          params,
          sessionId,
          signal: approvalController.signal,
          turn,
        }) ??
        Promise.reject(new Error(`Unsupported ${label} ACP request: ${method}`))
      );
    };

    const isPersistent = typeof adapter.acquireSession === "function";

    life.defer(() => {
      if (cancelGraceTimer !== null) {
        clearTimeout(cancelGraceTimer);
        cancelGraceTimer = null;
      }
      unregisterSession?.();
      unregisterSession = null;
      if (!isPersistent) connection?.close();
      approvalController.abort();
    });

    life.onAbort(() => {
      approvalController.abort();
      if (!connection) return;
      if (isPersistent) {
        if (sessionId && !connection.isClosed?.()) {
          connection.notify("session/cancel", { sessionId });
        }
        if (cancelGraceTimer === null) {
          cancelGraceTimer = setTimeout(() => {
            cancelGraceTimer = null;
            resolveCancelGrace?.();
          }, adapter.cancelGraceMs ?? 600);
          cancelGraceTimer.unref?.();
        }
        return;
      }
      if (sessionId) {
        connection.notify("session/cancel", { sessionId });
        setTimeout(() => connection?.close(), 250);
        return;
      }
      connection.close();
    });

    if (life.aborted) return;

    let freshReason = null;
    const acquirePersistentSession = async () => {
      const acquired = await adapter.acquireSession({
        acpMcpServers,
        life,
        model,
        permissionMode,
        preparedAttachments,
        projectPath,
        reasoningEffort,
        resumeSessionId,
      });
      if (!acquired || life.aborted) return;
      connection = acquired.connection;
      sessionId = acquired.sessionId;
      sessionState = acquired.sessionState;
      loadedSession = acquired.resumed;
      freshReason = acquired.freshReason;
      initializeResult = acquired.initializeResult ?? null;
      return true;
    };

    const loadSession = async () => {
      if (!initializeResult?.agentCapabilities?.loadSession) {
        freshReason = `${label} cannot load a saved session.`;
        return;
      }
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
    };

    const spawnSession = async () => {
      connection = await adapter.spawn({
        cwd: projectPath,
        model,
        permissionMode,
        reasoningEffort,
      });
      if (life.aborted) return;
      connection.onNotification = (method, params) => {
        if (method === "session/update") bridge.handleUpdate(params);
      };
      connection.onRequest = handleRequest;

      initializeResult = await connection.request("initialize", {
        clientCapabilities: {},
        clientInfo: { name: "dream", version: "1" },
        protocolVersion: 1,
      });
      if (life.aborted) return;
      await adapter.authenticate(connection, initializeResult);
      if (life.aborted) return;

      if (resumeSessionId) {
        await loadSession();
        if (life.aborted) return;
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

      return true;
    };

    const reportSession = () => {
      turn.session(sessionId, {
        reason: freshReason,
        resumed: loadedSession,
      });
    };

    const configureSession = async () => {
      if (adapter.reportSessionBeforeConfigure) reportSession();
      await adapter.configureSession?.(connection, {
        model,
        permissionMode,
        reasoningEffort,
        sessionId,
        sessionState,
      });
      if (life.aborted) return;

      if (!adapter.reportSessionBeforeConfigure) reportSession();
      const sessionError =
        agentCommand &&
        commandSessionError({ messages, resumed: loadedSession });
      if (sessionError) throw sessionError;
    };

    const sendPrompt = (promptBlocks) => {
      if (isPersistent && typeof connection.registerSession === "function") {
        unregisterSession = connection.registerSession(sessionId, {
          onRequest: handleRequest,
          onUpdate: bridge.handleUpdate,
        });
      }

      const promptTimeout =
        "promptTimeoutMs" in adapter ? adapter.promptTimeoutMs : 30 * 60_000;
      const promptPromise = connection.request(
        "session/prompt",
        { prompt: promptBlocks, sessionId },
        promptTimeout,
      );

      if (!isPersistent) return promptPromise;
      // Avoid unhandled rejection if cancel grace resolves before a late error.
      promptPromise.catch(() => {});
      const cancelGracePromise = new Promise((resolve) => {
        resolveCancelGrace = () => resolve({ stopReason: "cancelled" });
      });
      return Promise.race([promptPromise, cancelGracePromise]);
    };

    const acquireSession = isPersistent
      ? acquirePersistentSession
      : spawnSession;
    if (!(await acquireSession()) || life.aborted) return;
    await configureSession();
    if (life.aborted) return;
    const adapterContextWindow = adapter.getContextWindow?.(
      initializeResult,
      model,
    );

    const promptBlocks = buildPromptBlocks(
      preparedAttachments,
      loadedSession,
      adapterContextWindow,
    );
    if (life.aborted) return;
    const promptResult = await sendPrompt(promptBlocks);
    const usage = adapter.getUsage?.(promptResult);
    const resolvedWindow = bridge.getContextWindow() ?? adapterContextWindow;
    if (usage || !isPersistent) {
      turn.usage(usage, resolvedWindow);
    }
  };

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
    execute,
  });
};
