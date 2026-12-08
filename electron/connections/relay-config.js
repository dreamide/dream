// @ts-check
// Desktop main-process Relay configuration manager.
//
// Keeps the user's self-hosted relay URL and API key encrypted in OS secure
// storage (Electron safeStorage) beside the workspace database. Reads lazily
// after Electron's ready event so Linux credential backends are initialized.
// The API key never crosses IPC to the renderer; the main process attaches it
// to relay API calls and E2EE relay route sockets.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/**
 * Normalizes a required http(s) relay origin. Plain `http://` is permitted
 * only for loopback addresses so API keys never traverse the network in clear
 * text. Paths, query strings, and embedded credentials are rejected.
 * @param {unknown} value
 */
export const normalizeRelayUrl = (value) => {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    throw new Error("Enter your relay server URL.");
  }
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error("Relay URL must be a valid http:// or https:// address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Relay URL must be an http:// or https:// address.");
  }
  if (url.username || url.password) {
    throw new Error("Relay URL must not include embedded credentials.");
  }
  if (
    url.protocol === "http:" &&
    !LOOPBACK_HOSTS.has(url.hostname.toLowerCase())
  ) {
    throw new Error(
      "Use https:// for remote relay servers (http:// is allowed for localhost only).",
    );
  }
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
    throw new Error(
      "Relay URL must be a server origin without a path or query string (for example, https://relay.example.com).",
    );
  }
  return url.origin;
};

const normalizedDefaultRelayUrl = () => {
  const raw = (process.env.DREAM_RELAY_URL || "").trim();
  if (!raw) return "";
  try {
    return normalizeRelayUrl(raw);
  } catch {
    return "";
  }
};

export const DEFAULT_RELAY_URL = normalizedDefaultRelayUrl();

/**
 * @param {{
 *   file: string,
 *   legacyAccountFile?: string | null,
 *   safeStorage: {
 *     isEncryptionAvailable: () => boolean,
 *     getSelectedStorageBackend?: () => string,
 *     encryptString: (text: string) => Buffer,
 *     decryptString: (data: Buffer) => string,
 *   },
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export function createRelayConfig({
  file,
  legacyAccountFile = null,
  safeStorage,
  fetchImpl = (...args) => fetch(...args),
}) {
  /** @type {{ relayUrl: string, apiKey: string } | null} */
  let config = null;
  let loaded = false;
  let generation = 0;

  // Remove any legacy v1 account token file left behind from the old auth model.
  if (legacyAccountFile) {
    try {
      rmSync(legacyAccountFile, { force: true });
    } catch {
      // Ignore cleanup errors.
    }
  }

  const isEncryptionReady = () =>
    Boolean(
      safeStorage?.isEncryptionAvailable() &&
        safeStorage.getSelectedStorageBackend?.() !== "basic_text",
    );

  const requireEncryption = () => {
    if (!isEncryptionReady()) {
      throw new Error(
        "Unlock the OS credential store before saving Dream Relay credentials.",
      );
    }
  };

  const ensureLoaded = () => {
    if (loaded) return config;
    if (!existsSync(file)) {
      loaded = true;
      config = null;
      return null;
    }
    // Wait until safeStorage is ready (on Linux, after Electron's ready event)
    // before marking loaded, so an encrypted file is never silently dropped.
    if (!isEncryptionReady()) {
      return null;
    }
    loaded = true;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8"));
      if (
        !raw ||
        typeof raw !== "object" ||
        raw.version !== 2 ||
        raw.encrypted !== true ||
        typeof raw.apiKey !== "string" ||
        typeof raw.relayUrl !== "string"
      ) {
        config = null;
        return null;
      }
      const apiKey = safeStorage.decryptString(
        Buffer.from(raw.apiKey, "base64"),
      );
      if (!apiKey) {
        config = null;
        return null;
      }
      config = {
        relayUrl: normalizeRelayUrl(raw.relayUrl),
        apiKey,
      };
      return config;
    } catch {
      config = null;
      return null;
    }
  };

  const persist = (/** @type {typeof config} */ next) => {
    loaded = true;
    config = next;
    if (!next) {
      try {
        rmSync(file, { force: true });
      } catch {
        // Ignore.
      }
      return;
    }
    requireEncryption();
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const record = {
      version: 2,
      relayUrl: next.relayUrl,
      encrypted: true,
      apiKey: safeStorage.encryptString(next.apiKey).toString("base64"),
    };
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, {
      mode: 0o600,
    });
    renameSync(temp, file);
  };

  const requestJson = async (
    /** @type {string} */ relayUrl,
    /** @type {string} */ pathname,
    /** @type {RequestInit} */ init = {},
  ) => {
    const response = await fetchImpl(`${relayUrl}${pathname}`, {
      ...init,
      redirect: "error",
      headers: {
        "content-type": "application/json",
        ...(init.headers ?? {}),
      },
      signal: init.signal ?? AbortSignal.timeout(15_000),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        typeof data?.error === "string"
          ? data.error
          : response.status === 401
            ? "Invalid relay API key."
            : `Relay returned ${response.status}.`;
      const err = Object.assign(new Error(message), {
        status: response.status,
      });
      throw err;
    }
    if (!data || typeof data !== "object") {
      throw new Error("Server did not return a valid Dream Relay response.");
    }
    return data;
  };

  const requireConfigured = () => {
    const current = ensureLoaded();
    if (!current) throw new Error("Connect to a Dream Relay first.");
    return current;
  };

  return {
    /** Public relay configuration safe to send over IPC (never includes API key). */
    getConfig() {
      const current = ensureLoaded();
      return current
        ? {
            configured: true,
            relayUrl: current.relayUrl,
          }
        : {
            configured: false,
            relayUrl: DEFAULT_RELAY_URL,
          };
    },

    /** Main-process-only credential lookup for relay route connections. */
    getCredentials() {
      const current = ensureLoaded();
      return current
        ? { relayUrl: current.relayUrl, apiKey: current.apiKey }
        : null;
    },

    /**
     * Verifies `relayUrl` and `apiKey` against the relay server and saves them.
     * @param {{ relayUrl: string, apiKey: string }} payload
     */
    async connect({ relayUrl, apiKey }) {
      requireEncryption();
      const origin = normalizeRelayUrl(relayUrl);
      const trimmedKey = typeof apiKey === "string" ? apiKey.trim() : "";
      if (!trimmedKey) {
        throw new Error("Enter your relay API key.");
      }
      const op = ++generation;
      const data = await requestJson(origin, "/relay/machines", {
        method: "GET",
        headers: { authorization: `Bearer ${trimmedKey}` },
      });
      if (!Array.isArray(data.machines)) {
        throw new Error(
          "This server does not look like a Dream Relay instance.",
        );
      }
      if (op !== generation) {
        return this.getConfig();
      }
      persist({ relayUrl: origin, apiKey: trimmedKey });
      return this.getConfig();
    },

    /** Clears stored relay configuration. */
    disconnect() {
      generation += 1;
      persist(null);
      return this.getConfig();
    },

    /** Lists all machines registered on the configured relay. */
    async listMachines() {
      const current = requireConfigured();
      const data = await requestJson(current.relayUrl, "/relay/machines", {
        method: "GET",
        headers: { authorization: `Bearer ${current.apiKey}` },
      });
      return {
        relayUrl: current.relayUrl,
        machines: Array.isArray(data.machines) ? data.machines : [],
      };
    },

    /**
     * Registers a machine with the configured relay.
     * @param {{
     *   machineId: string,
     *   name: string,
     *   platform: string,
     *   publicKey: string,
     *   fingerprint: string,
     *   version?: string | null,
     * }} info
     */
    async registerMachine(info) {
      const current = requireConfigured();
      const data = await requestJson(
        current.relayUrl,
        "/relay/machines/register",
        {
          method: "POST",
          headers: { authorization: `Bearer ${current.apiKey}` },
          body: JSON.stringify(info),
        },
      );
      return {
        relayUrl: current.relayUrl,
        machine: data.machine,
        machineToken: String(data.machineToken),
      };
    },

    /** @param {string} machineId @param {string} name */
    async renameMachine(machineId, name) {
      const current = requireConfigured();
      const data = await requestJson(
        current.relayUrl,
        `/relay/machines/${encodeURIComponent(machineId)}`,
        {
          method: "PATCH",
          headers: { authorization: `Bearer ${current.apiKey}` },
          body: JSON.stringify({ name }),
        },
      );
      return data.machine;
    },

    /** @param {string} machineId */
    async deleteMachine(machineId) {
      const current = requireConfigured();
      await requestJson(
        current.relayUrl,
        `/relay/machines/${encodeURIComponent(machineId)}`,
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${current.apiKey}` },
        },
      );
      return true;
    },
  };
}
