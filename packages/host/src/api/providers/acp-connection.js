import readline from "node:readline";
import { stopChildProcess } from "../../process-tree.js";
import {
  formatAgentCliExitMessage,
  MAX_AGENT_CLI_STDERR_CHARS,
} from "./agent-cli-run.js";

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;

export class AcpConnection {
  constructor(
    child,
    label = "Agent",
    {
      defaultTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
      formatSpawnError,
      onClose,
      onActivity,
    } = {},
  ) {
    this.label = label;
    this.child = child;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.onClose = onClose ?? null;
    this.onActivity = onActivity ?? null;
    this.closed = false;
    this.stopping = false;
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = "";
    this.onNotification = null;
    this.onRequest = null;
    this.reader = readline.createInterface({ input: child.stdout });

    this.reader.on("line", (line) => this.handleLine(line));
    child.stderr?.on("data", (chunk) => {
      this.stderr = `${this.stderr}${chunk.toString()}`.slice(
        -MAX_AGENT_CLI_STDERR_CHARS,
      );
    });
    child.stdin?.on("error", (error) => this.handleClosed(error));
    child.on("error", (error) => {
      const formatted = formatSpawnError
        ? new Error(formatSpawnError(error))
        : error;
      this.handleClosed(formatted);
    });
    child.on("close", (code) => {
      const detail = this.stderr.trim();
      this.handleClosed(
        this.stopping
          ? null
          : new Error(
              detail ||
                (code === 0
                  ? `${this.label} ACP connection closed.`
                  : formatAgentCliExitMessage(this.label, code)),
            ),
      );
    });
  }

  get pendingCount() {
    return this.pending.size;
  }

  handleClosed(error) {
    if (this.closed) return;
    this.closed = true;
    this.reader.close();
    const closeError =
      error ?? new Error(`${this.label} ACP connection closed.`);
    this.failPending(closeError);
    this.onClose?.(closeError);
  }

  handleLine(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      return;
    }

    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      if (pending.timer !== null) clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(
          new Error(
            message.error.message ||
              message.error.data?.message ||
              JSON.stringify(message.error),
          ),
        );
      } else {
        pending.resolve(message.result ?? {});
      }
      this.onActivity?.();
      return;
    }

    if (message.method && message.id !== undefined) {
      void this.handleIncomingRequest(message);
      return;
    }

    if (message.method) {
      this.onNotification?.(message.method, message.params ?? {});
    }
  }

  async handleIncomingRequest(message) {
    try {
      if (!this.onRequest) {
        throw new Error(
          `Unsupported ${this.label} ACP request: ${message.method}`,
        );
      }
      const result = await this.onRequest(message.method, message.params ?? {});
      this.write({ id: message.id, jsonrpc: "2.0", result: result ?? {} });
    } catch (error) {
      this.write({
        error: {
          code: -32603,
          message:
            error instanceof Error
              ? error.message
              : `${this.label} ACP request failed.`,
        },
        id: message.id,
        jsonrpc: "2.0",
      });
    }
  }

  write(message) {
    if (this.closed || !this.child.stdin?.writable) return false;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
    return true;
  }

  /**
   * Sends a JSON-RPC request. Pass `timeoutMs: null` (or `0`) for long-lived
   * requests such as `session/prompt` that wait on background tasks.
   */
  request(method, params, timeoutMs = this.defaultTimeoutMs) {
    if (this.closed) {
      return Promise.reject(
        new Error(`${this.label} ACP connection is closed.`),
      );
    }

    this.onActivity?.();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer =
        typeof timeoutMs === "number" && timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(
                new Error(`${this.label} ACP ${method} request timed out.`),
              );
              this.onActivity?.();
            }, timeoutMs)
          : null;
      this.pending.set(id, { reject, resolve, timer });
      if (!this.write({ id, jsonrpc: "2.0", method, params })) {
        this.pending.delete(id);
        if (timer !== null) clearTimeout(timer);
        reject(new Error(`${this.label} ACP server is not running.`));
        this.onActivity?.();
      }
    });
  }

  notify(method, params) {
    this.write({ jsonrpc: "2.0", method, params });
  }

  failPending(error) {
    for (const pending of this.pending.values()) {
      if (pending.timer !== null) clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  async close() {
    if (this.closed || this.stopping) return;
    this.stopping = true;
    // Kill the whole tree: on Windows a CLI launched through a .cmd shim runs
    // as cmd.exe -> powershell -> node, and killing cmd.exe alone would leave
    // the agent running.
    await stopChildProcess(this.child);
    this.handleClosed(null);
  }
}
