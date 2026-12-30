import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { stopChildProcess } from "../../process-tree.js";
import { readCodexChatGptAuthTokens } from "../providers/codex-auth.js";
import {
  findRateLimitsObject,
  storeProviderUsageLimitSnapshot,
} from "../providers/usage-limits.js";
import {
  getCodexCliSpawnErrorMessage,
  resolveCodexCliLaunch,
} from "./codex-cli-launch.js";
import {
  getCodexMcpFingerprint,
  quoteShellArgs,
  toCodexConfigOverrides,
} from "./mcp-servers.js";

const MAX_STDERR_CHARS = 20_000;
const CODEX_IDLE_SHUTDOWN_MS = 10 * 60_000;

let sharedClient = null;
let sharedClientPromise = null;
let idleShutdownTimer = null;
const skillsChangedListeners = new Set();

const cancelIdleShutdown = () => {
  if (idleShutdownTimer !== null) {
    clearTimeout(idleShutdownTimer);
    idleShutdownTimer = null;
  }
};

const scheduleIdleShutdown = () => {
  cancelIdleShutdown();
  if (!sharedClient || sharedClient.isClosed()) {
    return;
  }
  if (sharedClient.getActiveThreadCount() > 0) {
    return;
  }
  idleShutdownTimer = setTimeout(() => {
    idleShutdownTimer = null;
    void stopIdleCodexAppServer();
  }, CODEX_IDLE_SHUTDOWN_MS);
  idleShutdownTimer.unref?.();
};

/**
 * Runs `listener` whenever the app-server reports that a watched skill file
 * changed. Returns an unsubscribe function.
 */
export const onCodexSkillsChanged = (listener) => {
  skillsChangedListeners.add(listener);
  return () => skillsChangedListeners.delete(listener);
};

const getMessageThreadId = (message) => {
  const params = message?.params;
  if (!params || typeof params !== "object") {
    return null;
  }

  const candidates = [
    params.threadId,
    params.thread?.id,
    params.turn?.threadId,
    params.item?.threadId,
  ];
  return (
    candidates.find(
      (value) => typeof value === "string" && value.trim().length > 0,
    ) ?? null
  );
};

const createCodexAppServerClient = async ({
  configOverrideArgs = [],
  fingerprint = "",
  onClosed,
}) => {
  const launch = await resolveCodexCliLaunch();
  const child = spawn(
    launch.command,
    [
      ...launch.argsPrefix,
      // Config overrides contain spaces and quotes; when going through cmd.exe
      // they must be quoted or the shell splits them into separate arguments.
      ...quoteShellArgs(configOverrideArgs, launch.shell ?? false),
      "--enable",
      "default_mode_request_user_input",
      "app-server",
    ],
    {
      cwd: process.cwd(),
      env: process.env,
      shell: launch.shell ?? false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    },
  );

  const pendingRequests = new Map();
  const threadHandlers = new Map();
  const childThreadRoots = new Map();
  const knownThreadIds = new Set();
  let nextRequestId = 1;
  let stdoutBuffer = "";
  let stderrBuffer = "";
  let closed = false;
  let stopping = false;

  const appendStderr = (value) => {
    stderrBuffer = `${stderrBuffer}${value}`.slice(-MAX_STDERR_CHARS);
  };

  const sendJson = (message) => {
    if (closed || !child.stdin.writable) {
      throw new Error("Codex app-server is not running.");
    }
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };

  const sendResponse = (id, result) => {
    sendJson({ id, jsonrpc: "2.0", result });
  };

  const sendErrorResponse = (id, errorMessage) => {
    sendJson({
      error: { code: -32_000, message: errorMessage },
      id,
      jsonrpc: "2.0",
    });
  };

  const sendRequest = (method, params) => {
    const id = nextRequestId++;
    const request = new Promise((resolve, reject) => {
      pendingRequests.set(id, { reject, resolve });
    });

    try {
      sendJson({ id, jsonrpc: "2.0", method, params });
    } catch (error) {
      pendingRequests.delete(id);
      return Promise.reject(error);
    }

    return request;
  };

  const resolveRootThreadId = (threadId) => {
    let currentThreadId = threadId;
    const visited = new Set();
    while (
      currentThreadId &&
      childThreadRoots.has(currentThreadId) &&
      !visited.has(currentThreadId)
    ) {
      visited.add(currentThreadId);
      currentThreadId = childThreadRoots.get(currentThreadId);
    }
    return currentThreadId;
  };

  const dispatchToThread = (message) => {
    const threadId = getMessageThreadId(message);
    if (!threadId) {
      return false;
    }

    const rootThreadId = resolveRootThreadId(threadId);
    const handlers = threadHandlers.get(rootThreadId);
    if (!handlers || handlers.size === 0) {
      return false;
    }

    for (const handler of handlers) {
      handler.onMessage(message);
    }
    return true;
  };

  const handleAuthRefreshRequest = async (message) => {
    try {
      const tokens = await readCodexChatGptAuthTokens();
      if (!tokens) {
        sendErrorResponse(message.id, "Codex login not found.");
        return;
      }
      sendResponse(message.id, tokens);
    } catch (error) {
      sendErrorResponse(
        message.id,
        error instanceof Error ? error.message : "Codex login refresh failed.",
      );
    }
  };

  const rememberThread = (thread) => {
    if (!thread?.id) {
      return;
    }
    knownThreadIds.add(thread.id);
    if (thread.parentThreadId) {
      childThreadRoots.set(
        thread.id,
        resolveRootThreadId(thread.parentThreadId),
      );
    }
  };

  const forgetThread = (threadId) => {
    if (!threadId) {
      return;
    }
    knownThreadIds.delete(threadId);
    childThreadRoots.delete(threadId);
  };

  const handleMessage = (message) => {
    if (!message || typeof message !== "object") {
      return;
    }

    // Only rate-limit/account/turn notifications and responses carry usage
    // snapshots; avoid scanning every streaming text/command delta object.
    const method = typeof message.method === "string" ? message.method : "";
    const mayCarryRateLimits =
      !method ||
      method.includes("rateLimit") ||
      method.includes("rate_limit") ||
      method.includes("account") ||
      method.includes("usage") ||
      method === "turn/completed";
    if (mayCarryRateLimits) {
      const rateLimits = findRateLimitsObject(message);
      if (rateLimits) {
        storeProviderUsageLimitSnapshot("openai", rateLimits, "codex");
      }
    }

    if (Object.hasOwn(message, "id") && message.method) {
      if (message.method === "account/chatgptAuthTokens/refresh") {
        void handleAuthRefreshRequest(message);
        return;
      }
      if (!dispatchToThread(message)) {
        sendErrorResponse(
          message.id,
          `No active Dream chat can handle ${message.method}.`,
        );
      }
      return;
    }

    if (Object.hasOwn(message, "id") && pendingRequests.has(message.id)) {
      const pending = pendingRequests.get(message.id);
      pendingRequests.delete(message.id);
      if (message.result?.thread) {
        rememberThread(message.result.thread);
      }
      if (message.error) {
        pending.reject(
          new Error(message.error.message || "Codex app-server error."),
        );
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (message.method === "thread/started") {
      rememberThread(message.params?.thread);
    }

    if (message.method === "skills/changed") {
      for (const listener of skillsChangedListeners) {
        listener();
      }
    }

    dispatchToThread(message);

    if (
      message.method === "thread/closed" ||
      message.method === "thread/deleted" ||
      message.method === "thread/archived"
    ) {
      forgetThread(getMessageThreadId(message));
    }
  };

  const stdoutDecoder = new StringDecoder("utf8");
  const handleStdoutChunk = (chunk) => {
    stdoutBuffer +=
      typeof chunk === "string" ? chunk : stdoutDecoder.write(chunk);

    let start = 0;
    let newlineIndex = stdoutBuffer.indexOf("\n", start);
    while (newlineIndex !== -1) {
      const line = stdoutBuffer.slice(start, newlineIndex).trim();
      start = newlineIndex + 1;
      newlineIndex = stdoutBuffer.indexOf("\n", start);
      if (!line) {
        continue;
      }
      try {
        handleMessage(JSON.parse(line));
      } catch {
        // A protocol line can contain private tool arguments, including HTML.
        appendStderr("Unable to process a Codex app-server message.\n");
      }
    }
    if (start > 0) {
      stdoutBuffer = stdoutBuffer.slice(start);
    }
  };

  const handleProcessClosed = (error) => {
    if (closed) {
      return;
    }
    closed = true;

    const closeError =
      error instanceof Error
        ? error
        : new Error(
            stderrBuffer.trim() ||
              (stopping
                ? "Codex app-server stopped."
                : "Codex app-server exited unexpectedly."),
          );
    for (const pending of pendingRequests.values()) {
      pending.reject(closeError);
    }
    pendingRequests.clear();

    if (!stopping) {
      for (const handlers of threadHandlers.values()) {
        for (const handler of handlers) {
          handler.onDisconnect(closeError);
        }
      }
    }
    threadHandlers.clear();
    childThreadRoots.clear();
    knownThreadIds.clear();
    onClosed(client);
  };

  const client = {
    fingerprint,
    getActiveThreadCount: () => threadHandlers.size,
    hasThread: (threadId) => knownThreadIds.has(threadId),
    isClosed: () => closed,
    registerThread: (threadId, handler) => {
      knownThreadIds.add(threadId);
      cancelIdleShutdown();
      const handlers = threadHandlers.get(threadId) ?? new Set();
      handlers.add(handler);
      threadHandlers.set(threadId, handlers);

      return () => {
        handlers.delete(handler);
        if (handlers.size === 0) {
          threadHandlers.delete(threadId);
          if (threadHandlers.size === 0) {
            scheduleIdleShutdown();
          }
        }
      };
    },
    sendErrorResponse,
    sendRequest,
    sendResponse,
    stop: async () => {
      if (closed || stopping) {
        return;
      }
      stopping = true;
      await stopChildProcess(child);
      handleProcessClosed();
    },
  };

  child.stdout.on("data", handleStdoutChunk);
  child.stderr.on("data", (chunk) => appendStderr(chunk.toString()));
  child.stdin.on("error", (error) => handleProcessClosed(error));
  child.once("error", (error) => {
    handleProcessClosed(new Error(getCodexCliSpawnErrorMessage(error)));
  });
  child.once("close", (code) => {
    handleProcessClosed(
      stopping
        ? null
        : new Error(
            stderrBuffer.trim() || `Codex app-server exited with code ${code}.`,
          ),
    );
  });

  try {
    await sendRequest("initialize", {
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
      },
      clientInfo: { name: "Dream", title: "Dream", version: "0.1.0" },
    });
    sendJson({ jsonrpc: "2.0", method: "initialized", params: {} });
  } catch (error) {
    await client.stop();
    throw error;
  }

  return client;
};

/**
 * Returns the shared `codex app-server` process, starting it on demand.
 *
 * MCP servers are passed as `-c mcp_servers.*` argv overrides, so a changed
 * server set requires a fresh process. The running process is only replaced
 * while it has no active threads; otherwise the current process is reused and
 * the new configuration applies once the in-flight Codex turns finish.
 *
 * Per-thread `config` overrides on `thread/start` would avoid restarts, but
 * they hang subsequent turns on codex-cli 0.154.x (openai/codex#45361).
 */
export const getCodexAppServerClient = async ({ mcpServers = [] } = {}) => {
  const fingerprint = getCodexMcpFingerprint(mcpServers);
  if (sharedClientPromise && !sharedClient) {
    // A startup is in flight; wait for it before comparing configuration.
    try {
      await sharedClientPromise;
    } catch {
      // Startup failed; fall through and try again below.
    }
  }
  if (sharedClient && !sharedClient.isClosed()) {
    if (sharedClient.fingerprint === fingerprint) {
      return sharedClient;
    }
    if (sharedClient.getActiveThreadCount() > 0) {
      console.warn(
        "[codex] MCP server configuration changed while Codex turns are active; the new configuration applies after they finish.",
      );
      return sharedClient;
    }
    await stopCodexAppServer();
  }
  if (!sharedClientPromise) {
    sharedClientPromise = createCodexAppServerClient({
      configOverrideArgs: toCodexConfigOverrides(mcpServers),
      fingerprint,
      onClosed: (client) => {
        cancelIdleShutdown();
        if (sharedClient === client) {
          sharedClient = null;
        }
        sharedClientPromise = null;
      },
    })
      .then((client) => {
        sharedClient = client;
        scheduleIdleShutdown();
        return client;
      })
      .catch((error) => {
        sharedClient = null;
        sharedClientPromise = null;
        throw error;
      });
  }
  return sharedClientPromise;
};

const CAPABILITIES_TIMEOUT_MS = 10_000;

/**
 * Whether Codex says its configured model provider can create images, or
 * null when it does not say. Asked of the shared process when one runs, else
 * of one of its own, so the shared process never restarts for it.
 * @returns {Promise<boolean | null>}
 */
export const readCodexImageSupport = async () => {
  let ownClient = null;
  let timer;
  try {
    let client = sharedClient;
    if (!client || client.isClosed()) {
      ownClient = await createCodexAppServerClient({
        configOverrideArgs: [],
        fingerprint: null,
        onClosed: () => {},
      });
      client = ownClient;
    }
    const capabilities = await Promise.race([
      client.sendRequest("modelProvider/capabilities/read", {}),
      new Promise((resolve) => {
        timer = setTimeout(resolve, CAPABILITIES_TIMEOUT_MS);
      }),
    ]);
    return typeof capabilities?.imageGeneration === "boolean"
      ? capabilities.imageGeneration
      : null;
  } catch {
    // An older Codex has no such request.
    return null;
  } finally {
    clearTimeout(timer);
    await ownClient?.stop();
  }
};

export const stopCodexAppServer = async () => {
  cancelIdleShutdown();
  const clientPromise = sharedClientPromise;
  sharedClient = null;
  sharedClientPromise = null;
  if (!clientPromise) {
    return;
  }

  try {
    const client = await clientPromise;
    await client.stop();
  } catch {
    // A failed startup has no remaining process to stop.
  }
};

/**
 * Stops the shared process when no Codex turn is running, so it releases any
 * directory handles it still holds (it restarts on demand). Returns whether a
 * process was stopped.
 */
export const stopIdleCodexAppServer = async () => {
  if (!sharedClient || sharedClient.isClosed()) {
    return false;
  }
  if (sharedClient.getActiveThreadCount() > 0) {
    return false;
  }
  await stopCodexAppServer();
  return true;
};
