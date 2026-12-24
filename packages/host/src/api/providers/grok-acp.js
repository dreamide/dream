import { spawn } from "node:child_process";
import { resolveCliCommandPath } from "../shared/cli.js";
import { AcpConnection } from "./acp-connection.js";
import { createAgentCliStopError } from "./agent-cli-run.js";

export { AcpConnection as GrokAcpConnection } from "./acp-connection.js";

const getGrokPermissionMode = ({ permissionMode }) => {
  if (permissionMode === "full-access") return "bypassPermissions";
  if (permissionMode === "auto-accept-edits") return "acceptEdits";
  return "default";
};

const createGrokArgs = ({
  permissionMode = "ask",
  model,
  reasoningEffort,
} = {}) => {
  const args = [
    "--no-auto-update",
    "--permission-mode",
    getGrokPermissionMode({ permissionMode }),
    "agent",
    "--no-leader",
  ];

  if (model) args.push("--model", model);
  if (reasoningEffort) args.push("--reasoning-effort", reasoningEffort);
  args.push("stdio");
  return args;
};

export const spawnGrokAcp = async (options = {}) => {
  const command = await resolveCliCommandPath("grok");
  if (!command) {
    throw new Error(
      "Grok Build CLI is not installed or not available on PATH.",
    );
  }

  const child = spawn(command, createGrokArgs(options), {
    cwd: options.cwd,
    env: {
      ...process.env,
      // Managed gateway MCPs materialize tool schemas under cwd. Dream does
      // not advertise those tools, so disable them unless the user opted in.
      GROK_MANAGED_MCPS_ENABLED: process.env.GROK_MANAGED_MCPS_ENABLED ?? "0",
    },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  return new AcpConnection(child, "Grok");
};

export const initializeGrokAcp = (connection) =>
  connection.request("initialize", {
    protocolVersion: 1,
    clientCapabilities: {},
  });

export const authenticateGrokAcp = async (connection, initializeResult) => {
  const methods = Array.isArray(initializeResult?.authMethods)
    ? initializeResult.authMethods
    : [];
  const methodIds = new Set(
    methods.map((method) => method?.id).filter(Boolean),
  );
  const advertisedDefault = initializeResult?._meta?.defaultAuthMethodId;
  const methodId =
    (process.env.XAI_API_KEY && methodIds.has("xai.api_key")
      ? "xai.api_key"
      : null) ||
    (methodIds.has(advertisedDefault) && advertisedDefault !== "grok.com"
      ? advertisedDefault
      : null) ||
    (methodIds.has("cached_token") ? "cached_token" : null);

  if (!methodId) {
    throw new Error(
      "Grok Build is not authenticated. Run `grok login` or configure XAI_API_KEY.",
    );
  }

  try {
    await connection.request("authenticate", {
      methodId,
      _meta: { headless: true },
    });
    return methodId;
  } catch (error) {
    throw new Error(
      error instanceof Error && error.message
        ? `Grok authentication failed: ${error.message}`
        : "Grok authentication failed. Run `grok login` and try again.",
    );
  }
};

export const getGrokModelsFromInitializeResult = (initializeResult) => {
  const modelState = initializeResult?._meta?.modelState;
  return Array.isArray(modelState?.availableModels)
    ? modelState.availableModels
    : [];
};

const GROK_MODELS_UPDATE_TIMEOUT_MS = 5_000;

export const getGrokModelsFromUpdate = (params) =>
  Array.isArray(params?.availableModels) ? params.availableModels : [];

/**
 * Reads Grok Build's available models over an ACP connection.
 *
 * When a cached OIDC session token is expired and Grok's local model cache is
 * stale or missing, `initialize` refreshes the token and returns only embedded
 * fallback models while the remote model catalog fetch finishes asynchronously
 * and is pushed via `_x.ai/models/update`. Authenticating and waiting briefly
 * for that notification yields the full catalog on the first read.
 */
export const fetchGrokAcpModels = async (
  connection,
  { updateTimeoutMs = GROK_MODELS_UPDATE_TIMEOUT_MS } = {},
) => {
  let updatedModels = null;
  let resolveUpdate = null;
  const previousOnNotification = connection.onNotification;
  const previousOnClose = connection.onClose;

  connection.onNotification = (method, params) => {
    previousOnNotification?.(method, params);
    if (method !== "_x.ai/models/update") return;
    const models = getGrokModelsFromUpdate(params);
    if (models.length === 0) return;
    updatedModels = models;
    resolveUpdate?.(models);
  };

  connection.onClose = (error) => {
    previousOnClose?.(error);
    resolveUpdate?.(null);
  };

  try {
    const initializeResult = await initializeGrokAcp(connection);
    const initialModels = getGrokModelsFromInitializeResult(initializeResult);
    const authMethodId = await authenticateGrokAcp(
      connection,
      initializeResult,
    );

    if (updatedModels) {
      return updatedModels;
    }

    // API-key sessions fetch the catalog synchronously during `initialize` and
    // do not emit `_x.ai/models/update` after `authenticate`.
    if (authMethodId === "xai.api_key" || connection.closed) {
      return initialModels;
    }

    const refreshedModels = await new Promise((resolve) => {
      let timer = null;
      const finish = (models) => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        resolveUpdate = null;
        resolve(models);
      };
      resolveUpdate = finish;
      if (updatedModels) {
        finish(updatedModels);
        return;
      }
      if (connection.closed) {
        finish(null);
        return;
      }
      timer = setTimeout(() => finish(null), updateTimeoutMs);
    });

    return refreshedModels ?? initialModels;
  } finally {
    resolveUpdate = null;
    connection.onNotification = previousOnNotification;
    connection.onClose = previousOnClose;
  }
};

/**
 * One prompt over a fresh ACP connection, closed (with its process tree)
 * afterwards. `timeoutMs` bounds the prompt request; `signal` closes the
 * connection early and rejects.
 */
export const runGrokPrompt = async ({
  cwd,
  model,
  prompt,
  reasoningEffort = "low",
  signal,
  timeoutMs = 120_000,
}) => {
  if (signal?.aborted) {
    throw createAgentCliStopError("Grok");
  }
  let connection = null;
  let text = "";
  const onAbort = () => connection?.close();
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    connection = await spawnGrokAcp({
      permissionMode: "ask",
      cwd,
      model,
      reasoningEffort,
    });
    if (signal?.aborted) {
      throw createAgentCliStopError("Grok");
    }
    connection.onNotification = (method, params) => {
      const update = params?.update;
      if (
        method === "session/update" &&
        update?.sessionUpdate === "agent_message_chunk" &&
        typeof update.content?.text === "string"
      ) {
        text += update.content.text;
      }
    };
    connection.onRequest = (method) => {
      if (method === "session/request_permission") {
        return { outcome: { outcome: "cancelled" } };
      }
      throw new Error(`Unsupported Grok ACP request: ${method}`);
    };

    const initializeResult = await initializeGrokAcp(connection);
    await authenticateGrokAcp(connection, initializeResult);
    const session = await connection.request("session/new", {
      cwd,
      mcpServers: [],
    });
    if (!session?.sessionId) {
      throw new Error("Grok Build did not return a session id.");
    }
    await connection.request(
      "session/prompt",
      {
        prompt: [{ text: String(prompt ?? ""), type: "text" }],
        sessionId: session.sessionId,
      },
      timeoutMs,
    );
    return text.trim();
  } catch (error) {
    throw signal?.aborted ? createAgentCliStopError("Grok") : error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    connection?.close();
  }
};
