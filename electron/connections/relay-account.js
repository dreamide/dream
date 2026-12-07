// @ts-check
// Desktop main-process Relay account manager.
//
// Keeps the user's relay session token in OS secure storage (Electron
// safeStorage) in a private file beside the workspace database. Tokens never
// cross IPC to the renderer; the main process attaches them to relay API calls
// and E2EE relay route sockets.

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export const DEFAULT_RELAY_URL =
  process.env.DREAM_RELAY_URL || "https://app.dreamide.dev";

const normalizeRelayUrl = (/** @type {unknown} */ value) => {
  const raw =
    typeof value === "string" && value.trim()
      ? value.trim()
      : DEFAULT_RELAY_URL;
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const url = new URL(withScheme);
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Relay URL must be an http:// or https:// address.");
  }
  return url.origin;
};

/**
 * @param {{
 *   file: string,
 *   safeStorage?: {
 *     isEncryptionAvailable: () => boolean,
 *     encryptString: (text: string) => Buffer,
 *     decryptString: (data: Buffer) => string,
 *   } | null,
 *   fetchImpl?: typeof fetch,
 * }} options
 */
export function createRelayAccount({
  file,
  safeStorage = null,
  fetchImpl = (...args) => fetch(...args),
}) {
  /** @type {{ relayUrl: string, token: string, user: { id: string, email: string, name: string } } | null} */
  let session = null;

  const canEncrypt = () => Boolean(safeStorage?.isEncryptionAvailable());

  const load = () => {
    if (!existsSync(file)) return null;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8"));
      if (!raw || typeof raw !== "object") return null;
      let token = null;
      if (raw.encrypted && typeof raw.token === "string") {
        if (!canEncrypt()) return null;
        token = safeStorage.decryptString(Buffer.from(raw.token, "base64"));
      } else if (!raw.encrypted && typeof raw.token === "string") {
        token = raw.token;
      }
      if (!token || typeof raw.relayUrl !== "string" || !raw.user?.id) {
        return null;
      }
      return {
        relayUrl: raw.relayUrl,
        token,
        user: {
          id: String(raw.user.id),
          email: String(raw.user.email ?? ""),
          name: String(raw.user.name ?? ""),
        },
      };
    } catch {
      return null;
    }
  };

  const persist = (/** @type {typeof session} */ next) => {
    session = next;
    if (!next) {
      try {
        rmSync(file, { force: true });
      } catch {
        // Ignore.
      }
      return;
    }
    mkdirSync(path.dirname(file), { recursive: true });
    const encrypted = canEncrypt();
    const record = {
      version: 1,
      relayUrl: next.relayUrl,
      user: next.user,
      encrypted,
      token: encrypted
        ? safeStorage.encryptString(next.token).toString("base64")
        : next.token,
    };
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(record, null, 2)}\n`, {
      mode: 0o600,
    });
    renameSync(temp, file);
  };

  session = load();

  const requestJson = async (
    /** @type {string} */ relayUrl,
    /** @type {string} */ pathname,
    /** @type {RequestInit} */ init = {},
  ) => {
    const response = await fetchImpl(`${relayUrl}${pathname}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...(init.headers ?? {}),
      },
      signal: init.signal ?? AbortSignal.timeout(15_000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = Object.assign(
        new Error(
          typeof data?.error === "string"
            ? data.error
            : `Relay returned ${response.status}.`,
        ),
        { status: response.status },
      );
      throw err;
    }
    return data;
  };

  const requireSignedIn = () => {
    if (!session) throw new Error("Sign in to Dream Relay first.");
    return session;
  };

  return {
    /** Public account state safe to send over IPC (never includes token). */
    getAccount() {
      return session
        ? {
            signedIn: true,
            relayUrl: session.relayUrl,
            user: session.user,
          }
        : {
            signedIn: false,
            relayUrl: DEFAULT_RELAY_URL,
            user: null,
          };
    },

    /** Main-process-only credential lookup for relay route connections. */
    getCredentials() {
      return session
        ? { relayUrl: session.relayUrl, token: session.token }
        : null;
    },

    /**
     * Signs in or registers an account on `relayUrl` and stores the token.
     * @param {{
     *   relayUrl?: string,
     *   email: string,
     *   password: string,
     *   mode?: "login" | "register",
     *   name?: string,
     *   label?: string,
     * }} payload
     */
    async login({ relayUrl, email, password, mode = "login", name, label }) {
      const origin = normalizeRelayUrl(relayUrl);
      const endpoint =
        mode === "register" ? "/relay/auth/register" : "/relay/auth/login";
      const result = await requestJson(origin, endpoint, {
        method: "POST",
        body: JSON.stringify({ email, password, name, label }),
      });
      persist({
        relayUrl: origin,
        token: result.token,
        user: result.user,
      });
      return this.getAccount();
    },

    /** Signs out and clears stored credentials. */
    async logout() {
      const current = session;
      persist(null);
      if (current) {
        await requestJson(current.relayUrl, "/relay/auth/logout", {
          method: "POST",
          headers: { authorization: `Bearer ${current.token}` },
          body: "{}",
        }).catch(() => {});
      }
      return this.getAccount();
    },

    /** Lists all machines registered under the signed-in account. */
    async listMachines() {
      const current = requireSignedIn();
      try {
        const data = await requestJson(current.relayUrl, "/relay/machines", {
          method: "GET",
          headers: { authorization: `Bearer ${current.token}` },
        });
        return {
          relayUrl: current.relayUrl,
          machines: Array.isArray(data.machines) ? data.machines : [],
        };
      } catch (error) {
        if (error?.status === 401) {
          persist(null);
        }
        throw error;
      }
    },

    /**
     * Registers a machine with the relay under the signed-in account.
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
      const current = requireSignedIn();
      const data = await requestJson(
        current.relayUrl,
        "/relay/machines/register",
        {
          method: "POST",
          headers: { authorization: `Bearer ${current.token}` },
          body: JSON.stringify(info),
        },
      );
      return {
        relayUrl: current.relayUrl,
        userEmail: current.user.email,
        machine: data.machine,
        machineToken: String(data.machineToken),
      };
    },

    /** @param {string} machineId @param {string} name */
    async renameMachine(machineId, name) {
      const current = requireSignedIn();
      const data = await requestJson(
        current.relayUrl,
        `/relay/machines/${encodeURIComponent(machineId)}`,
        {
          method: "PATCH",
          headers: { authorization: `Bearer ${current.token}` },
          body: JSON.stringify({ name }),
        },
      );
      return data.machine;
    },

    /** @param {string} machineId */
    async deleteMachine(machineId) {
      const current = requireSignedIn();
      await requestJson(
        current.relayUrl,
        `/relay/machines/${encodeURIComponent(machineId)}`,
        {
          method: "DELETE",
          headers: { authorization: `Bearer ${current.token}` },
        },
      );
      return true;
    },
  };
}
