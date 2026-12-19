// Shared persistent `agy acp` multiplexed client over `AcpConnection`.
//
// Antigravity's one-shot `--output-format stream-json` CLI boots a fresh
// language server per turn and head-of-line blocks stdout whenever a
// background tool is active. Multiplexing sessions over one persistent
// `AcpConnection` keeps sessions warm across turns and streams concurrent
// chats live by `sessionId`.

import { spawn } from "node:child_process";
import { AcpConnection } from "../providers/acp-connection.js";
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
  onIdleChange,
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

  let initializeResult = null;
  const activeSessions = new Map();
  const knownSessions = new Set();

  const notifyIdleState = () => {
    if (!onIdleChange || connection.closed) return;
    onIdleChange(activeSessions.size === 0 && connection.pendingCount === 0);
  };

  const connection = new AcpConnection(child, "Antigravity", {
    defaultTimeoutMs: DEFAULT_CONTROL_REQUEST_TIMEOUT_MS,
    formatSpawnError: getAntigravityCliSpawnErrorMessage,
    onActivity: notifyIdleState,
    onClose: (closeError) => {
      knownSessions.clear();
      for (const handlers of activeSessions.values()) {
        for (const handler of handlers) {
          handler.onClose?.(closeError);
        }
      }
      activeSessions.clear();
      onClosed?.(client);
    },
  });

  connection.onNotification = (method, params) => {
    if (method !== "session/update") return;
    const sessionId =
      typeof params?.sessionId === "string" ? params.sessionId : null;
    const handlers = sessionId ? activeSessions.get(sessionId) : null;
    if (!handlers) return;
    for (const handler of [...handlers]) {
      handler.onUpdate?.(params);
    }
  };

  connection.onRequest = async (method, params) => {
    const sessionId =
      typeof params?.sessionId === "string" ? params.sessionId : null;
    const handlers = sessionId ? activeSessions.get(sessionId) : null;
    const handler = handlers ? [...handlers].at(-1) : null;
    if (handler?.onRequest) {
      return handler.onRequest(method, params);
    }
    if (method === "session/request_permission") {
      return (
        (await handler?.onPermissionRequest?.(params)) ?? {
          outcome: { outcome: "cancelled" },
        }
      );
    }
    if (method === "elicitation/create") {
      return (
        (await handler?.onElicitation?.(params)) ?? {
          action: "cancel",
        }
      );
    }
    throw new Error(`Unsupported Antigravity ACP request: ${method}`);
  };

  const client = {
    getActiveSessionCount: () => activeSessions.size,
    getInitializeResult: () => initializeResult,
    hasSession: (sessionId) => knownSessions.has(sessionId),
    isClosed: () => connection.closed,
    markKnownSession: (sessionId) => {
      if (typeof sessionId === "string" && sessionId.trim()) {
        knownSessions.add(sessionId.trim());
      }
    },
    notify: (method, params) => connection.notify(method, params),
    registerSession: (sessionId, handler) => {
      knownSessions.add(sessionId);
      const handlers = activeSessions.get(sessionId) ?? new Set();
      handlers.add(handler);
      activeSessions.set(sessionId, handlers);
      notifyIdleState();

      return () => {
        handlers.delete(handler);
        if (handlers.size === 0) {
          activeSessions.delete(sessionId);
          notifyIdleState();
        }
      };
    },
    request: (method, params, timeoutMs = DEFAULT_CONTROL_REQUEST_TIMEOUT_MS) =>
      connection.request(method, params, timeoutMs),
    stop: () => connection.close(),
  };

  try {
    initializeResult = await client.request("initialize", {
      clientCapabilities: { elicitation: { form: true } },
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
    let createdPromise;
    createdPromise = createAntigravityAcpClient({
      onClosed: (client) => {
        if (sharedClient === client) {
          cancelIdleShutdown();
          sharedClient = null;
        }
        if (sharedClientPromise === createdPromise) {
          sharedClientPromise = null;
        }
      },
      onIdleChange: (idle) => {
        if (idle) scheduleIdleShutdown();
        else cancelIdleShutdown();
      },
    })
      .then((client) => {
        if (sharedClientPromise === createdPromise) {
          sharedClient = client;
          scheduleIdleShutdown();
        }
        return client;
      })
      .catch((error) => {
        if (sharedClientPromise === createdPromise) {
          sharedClient = null;
          sharedClientPromise = null;
        }
        throw error;
      });
    sharedClientPromise = createdPromise;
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
