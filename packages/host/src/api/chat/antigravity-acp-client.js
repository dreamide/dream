// Shared persistent `agy acp` JSON-RPC process for the Dream host.
//
// Antigravity's one-shot `--output-format stream-json` CLI boots a fresh
// language server per turn (injecting server-restart notices into every
// resumed conversation) and head-of-line blocks stdout whenever a background
// tool (`schedule`, backgrounded `run_command`, subagents) is active.
//
// Running a single shared `agy acp` process per host solves both: sessions
// stay warm across consecutive turns with no server restarts, concurrent chats
// multiplex by `sessionId`, and `session/update` streams text, thoughts, tool
// updates, permissions, and reactive wakeups live without head-of-line blocks.

import { spawn } from "node:child_process";
import readline from "node:readline";
import { stopChildProcess } from "../../process-tree.js";
import {
  formatAgentCliExitMessage,
  MAX_AGENT_CLI_STDERR_CHARS,
} from "../providers/agent-cli-run.js";
import {
  getAntigravityCliSpawnErrorMessage,
  resolveAntigravityCliLaunch,
} from "../providers/antigravity-cli.js";

const DEFAULT_CONTROL_REQUEST_TIMEOUT_MS = 60_000;
const ANTIGRAVITY_IDLE_SHUTDOWN_MS = 10 * 60_000;

let sharedClient = null;
let sharedClientPromise = null;
let idleShutdownTimer = null;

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
  if (sharedClient.getActiveSessionCount() > 0) {
    return;
  }
  idleShutdownTimer = setTimeout(() => {
    idleShutdownTimer = null;
    void stopIdleAntigravityAcpClient();
  }, ANTIGRAVITY_IDLE_SHUTDOWN_MS);
  idleShutdownTimer.unref?.();
};

export const createAntigravityAcpClient = async ({
  launch: providedLaunch,
  onClosed,
  spawnProcess = spawn,
} = {}) => {
  const launch = providedLaunch ?? (await resolveAntigravityCliLaunch());
  const args = [...(launch.argsPrefix ?? []), "acp"];

  let child;
  try {
    child = spawnProcess(launch.command, args, {
      cwd: process.cwd(),
      env: process.env,
      shell: launch.shell ?? false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (error) {
    throw new Error(getAntigravityCliSpawnErrorMessage(error));
  }

  let closed = false;
  let stopping = false;
  let nextId = 1;
  let stderrBuffer = "";
  let initializeResult = null;
  const pending = new Map();
  const activeSessions = new Map();
  const knownSessions = new Set();
  const reader = readline.createInterface({ input: child.stdout });

  const appendStderr = (text) => {
    stderrBuffer = `${stderrBuffer}${text}`.slice(-MAX_AGENT_CLI_STDERR_CHARS);
  };

  const writeMessage = (message) => {
    if (closed || !child.stdin?.writable) {
      throw new Error("Antigravity ACP server is not running.");
    }
    child.stdin.write(`${JSON.stringify(message)}\n`);
  };

  const failPending = (error) => {
    for (const entry of pending.values()) {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
      entry.reject(error);
    }
    pending.clear();
  };

  const handleClosed = (error) => {
    if (closed) {
      return;
    }
    closed = true;
    reader.close();
    knownSessions.clear();
    const closeError = error ?? new Error("Antigravity ACP connection closed.");
    failPending(closeError);
    for (const handlers of activeSessions.values()) {
      for (const handler of handlers) {
        handler.onClose?.(closeError);
      }
    }
    activeSessions.clear();
    onClosed?.(client);
  };

  const handleIncomingRequest = async (message) => {
    try {
      const sessionId =
        typeof message.params?.sessionId === "string"
          ? message.params.sessionId
          : null;
      const handlers = sessionId ? activeSessions.get(sessionId) : null;
      const handler = handlers ? [...handlers].at(-1) : null;
      if (
        message.method === "session/request_permission" &&
        handler?.onPermissionRequest
      ) {
        const result = await handler.onPermissionRequest(message.params ?? {});
        if (!closed && child.stdin?.writable) {
          writeMessage({
            id: message.id,
            jsonrpc: "2.0",
            result: result ?? { outcome: { outcome: "cancelled" } },
          });
        }
        return;
      }
      if (message.method === "session/request_permission") {
        if (!closed && child.stdin?.writable) {
          writeMessage({
            id: message.id,
            jsonrpc: "2.0",
            result: { outcome: { outcome: "cancelled" } },
          });
        }
        return;
      }
      throw new Error(`Unsupported Antigravity ACP request: ${message.method}`);
    } catch (error) {
      if (!closed && child.stdin?.writable) {
        writeMessage({
          error: {
            code: -32603,
            message:
              error instanceof Error
                ? error.message
                : "Antigravity ACP request failed.",
          },
          id: message.id,
          jsonrpc: "2.0",
        });
      }
    }
  };

  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return;
    }

    if (message.id !== undefined && !message.method) {
      const entry = pending.get(message.id);
      if (!entry) {
        return;
      }
      pending.delete(message.id);
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
      if (message.error) {
        entry.reject(
          new Error(
            message.error.message ||
              message.error.data?.message ||
              JSON.stringify(message.error),
          ),
        );
      } else {
        entry.resolve(message.result ?? {});
      }
      return;
    }

    if (message.method && message.id !== undefined) {
      void handleIncomingRequest(message);
      return;
    }

    if (message.method === "session/update") {
      const params = message.params ?? {};
      const sessionId =
        typeof params.sessionId === "string" ? params.sessionId : null;
      const handlers = sessionId ? activeSessions.get(sessionId) : null;
      if (!handlers) {
        return;
      }
      for (const handler of [...handlers]) {
        handler.onUpdate?.(params);
      }
    }
  };

  /**
   * Sends a JSON-RPC request. Pass `timeoutMs: null` (or `0`) for long-lived
   * turns (`session/prompt`) that wait on background tasks or timers.
   */
  const request = (
    method,
    params,
    timeoutMs = DEFAULT_CONTROL_REQUEST_TIMEOUT_MS,
  ) => {
    if (closed) {
      return Promise.reject(new Error("Antigravity ACP connection is closed."));
    }
    cancelIdleShutdown();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const finish = (fn, value) => {
        if (activeSessions.size === 0 && pending.size === 0 && !closed) {
          scheduleIdleShutdown();
        }
        fn(value);
      };
      const timer =
        typeof timeoutMs === "number" && timeoutMs > 0
          ? setTimeout(() => {
              pending.delete(id);
              finish(
                reject,
                new Error(`Antigravity ACP ${method} request timed out.`),
              );
            }, timeoutMs)
          : null;
      pending.set(id, {
        reject: (err) => finish(reject, err),
        resolve: (val) => finish(resolve, val),
        timer,
      });
      try {
        writeMessage({ id, jsonrpc: "2.0", method, params });
      } catch (error) {
        pending.delete(id);
        if (timer !== null) {
          clearTimeout(timer);
        }
        finish(reject, error);
      }
    });
  };

  const notify = (method, params) => {
    if (closed || !child.stdin?.writable) {
      return;
    }
    writeMessage({ jsonrpc: "2.0", method, params });
  };

  const client = {
    getActiveSessionCount: () => activeSessions.size,
    getInitializeResult: () => initializeResult,
    hasSession: (sessionId) => knownSessions.has(sessionId),
    isClosed: () => closed,
    markKnownSession: (sessionId) => {
      if (typeof sessionId === "string" && sessionId.trim()) {
        knownSessions.add(sessionId.trim());
      }
    },
    notify,
    registerSession: (sessionId, handler) => {
      cancelIdleShutdown();
      knownSessions.add(sessionId);
      const handlers = activeSessions.get(sessionId) ?? new Set();
      handlers.add(handler);
      activeSessions.set(sessionId, handlers);

      return () => {
        handlers.delete(handler);
        if (handlers.size === 0) {
          activeSessions.delete(sessionId);
          if (activeSessions.size === 0) {
            scheduleIdleShutdown();
          }
        }
      };
    },
    request,
    stop: async () => {
      if (closed || stopping) {
        return;
      }
      stopping = true;
      await stopChildProcess(child);
      handleClosed(null);
    },
  };

  reader.on("line", handleLine);
  child.stderr?.on("data", (chunk) => appendStderr(chunk.toString()));
  child.stdin?.on("error", (error) => handleClosed(error));
  child.once("error", (error) => {
    handleClosed(new Error(getAntigravityCliSpawnErrorMessage(error)));
  });
  child.once("close", (code) => {
    handleClosed(
      stopping
        ? null
        : new Error(
            stderrBuffer.trim() ||
              (code === 0
                ? "Antigravity ACP connection closed."
                : formatAgentCliExitMessage("Antigravity", code)),
          ),
    );
  });

  try {
    initializeResult = await request("initialize", {
      clientCapabilities: {},
      clientInfo: { name: "dream", version: "1" },
      protocolVersion: 1,
    });
  } catch (error) {
    await client.stop();
    throw error;
  }

  return client;
};

/**
 * Returns the shared `agy acp` process for this Dream host, starting it on
 * demand and reusing it across turns and concurrent chats.
 */
export const getAntigravityAcpClient = async () => {
  if (sharedClient && !sharedClient.isClosed()) {
    return sharedClient;
  }
  if (!sharedClientPromise) {
    sharedClientPromise = createAntigravityAcpClient({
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

export const stopAntigravityAcpClient = async () => {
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
 * Stops the shared `agy acp` process when no Antigravity turn is running,
 * releasing directory handles on Windows before a project folder is deleted.
 */
export const stopIdleAntigravityAcpClient = async () => {
  if (!sharedClient || sharedClient.isClosed()) {
    return false;
  }
  if (sharedClient.getActiveSessionCount() > 0) {
    return false;
  }
  await stopAntigravityAcpClient();
  return true;
};
