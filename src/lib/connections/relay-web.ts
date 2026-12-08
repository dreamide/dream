/**
 * Browser-side personal relay runtime: manages API-key unlock cookies,
 * real-time host presence (`/relay/ws/events`), URL routing (`/m/:machineId`),
 * and end-to-end encrypted tunnels (`createRelayClientSession`) per host.
 *
 * When running in a browser against `@dream/relay`, `hostFetch` and
 * `hostSocket` transparently route through the active host's E2EE tunnel.
 */
import { createRelayClientSession } from "@dream/protocol/relay-mux.js";
import { useSyncExternalStore } from "react";
import type { RelayMachineInfo } from "@/types/ide";
import { LOCAL_HOST_ID } from "../host-routing";
import type { HostSocketTransport } from "../host-socket";
import { getClientPlatform } from "./platform";

export type WebRelayPhase = "checking" | "locked" | "unlocked";

export interface WebRelaySnapshot {
  phase: WebRelayPhase;
  machines: RelayMachineInfo[];
  selectedMachineId: string | null;
  error: string | null;
}

interface ActiveTunnel {
  machineId: string;
  ws: WebSocket;
  session: ReturnType<typeof createRelayClientSession>;
}

const PRESENCE_BACKOFF_MS = [3_000, 6_000, 12_000, 24_000, 30_000];

const listeners = new Set<() => void>();
const tunnels = new Map<string, ActiveTunnel>();
let presenceWs: WebSocket | null = null;
let presenceReconnectTimer: number | null = null;
let presenceAttempt = 0;
let initialized = false;
let authEpoch = 0;

let snapshot: WebRelaySnapshot = {
  phase: "checking",
  machines: [],
  selectedMachineId: null,
  error: null,
};

const emit = () => {
  for (const listener of listeners) listener();
};

const updateSnapshot = (patch: Partial<WebRelaySnapshot>) => {
  snapshot = { ...snapshot, ...patch };
  emit();
};

const machineIdFromUrl = (): string | null => {
  if (typeof window === "undefined") return null;
  const match = window.location.pathname.match(/^\/m\/([^/]+)/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return null;
  }
};

const syncUrlToMachine = (machineId: string | null) => {
  if (typeof window === "undefined") return;
  const target = machineId ? `/m/${encodeURIComponent(machineId)}` : "/";
  if (window.location.pathname !== target) {
    window.history.replaceState(null, "", target);
  }
};

const pickDefaultMachine = (
  machines: RelayMachineInfo[],
  preferred: string | null,
): string | null => {
  if (preferred && machines.some((m) => m.id === preferred)) return preferred;
  const fromUrl = machineIdFromUrl();
  if (fromUrl && machines.some((m) => m.id === fromUrl)) return fromUrl;
  const online = machines.find((m) => m.online);
  return online?.id ?? machines[0]?.id ?? null;
};

const closeAllTunnels = (reason = "Relay locked.") => {
  for (const entry of tunnels.values()) {
    entry.session.close(reason);
    try {
      entry.ws.close();
    } catch {
      // Ignore.
    }
  }
  tunnels.clear();
};

const stopPresence = () => {
  presenceAttempt = 0;
  if (presenceReconnectTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(presenceReconnectTimer);
    presenceReconnectTimer = null;
  }
  if (presenceWs) {
    const ws = presenceWs;
    presenceWs = null;
    try {
      ws.close();
    } catch {
      // Ignore.
    }
  }
};

const resetToLocked = (error: string | null = null, clearUrl = true) => {
  authEpoch += 1;
  stopPresence();
  closeAllTunnels("Relay locked.");
  updateSnapshot({
    phase: "locked",
    machines: [],
    selectedMachineId: null,
    error,
  });
  if (clearUrl) syncUrlToMachine(null);
};

const startPresence = () => {
  if (typeof window === "undefined" || presenceWs) return;
  const epoch = authEpoch;
  const url = new URL("/relay/ws/events", window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(url.href);
  presenceWs = ws;

  ws.onopen = () => {
    if (epoch !== authEpoch) return;
    presenceAttempt = 0;
  };

  ws.onmessage = (event) => {
    if (epoch !== authEpoch) return;
    try {
      const msg = JSON.parse(String(event.data));
      if (msg?.t === "machines" && Array.isArray(msg.machines)) {
        const machines = msg.machines as RelayMachineInfo[];
        const selectedMachineId = pickDefaultMachine(
          machines,
          snapshot.selectedMachineId,
        );
        updateSnapshot({ machines, selectedMachineId });
        syncUrlToMachine(selectedMachineId);
        return;
      }
      if (msg?.t === "machine_status" && typeof msg.machineId === "string") {
        const machines = snapshot.machines.map((m) =>
          m.id === msg.machineId
            ? {
                ...m,
                online: Boolean(msg.online),
                lastSeenAt:
                  typeof msg.lastSeenAt === "string"
                    ? msg.lastSeenAt
                    : m.lastSeenAt,
              }
            : m,
        );
        const selectedMachineId = pickDefaultMachine(
          machines,
          snapshot.selectedMachineId,
        );
        updateSnapshot({ machines, selectedMachineId });
      }
    } catch {
      // Ignore malformed presence message.
    }
  };

  ws.onclose = () => {
    if (presenceWs === ws) presenceWs = null;
    if (epoch !== authEpoch || snapshot.phase !== "unlocked") return;
    const delay =
      PRESENCE_BACKOFF_MS[
        Math.min(presenceAttempt, PRESENCE_BACKOFF_MS.length - 1)
      ];
    presenceAttempt += 1;
    presenceReconnectTimer = window.setTimeout(() => {
      presenceReconnectTimer = null;
      if (epoch !== authEpoch || snapshot.phase !== "unlocked") return;
      void fetch("/relay/auth/status", { credentials: "same-origin" })
        .then(async (res) => {
          if (epoch !== authEpoch || snapshot.phase !== "unlocked") return;
          if (res.status === 401 || res.status === 403) {
            resetToLocked("Relay session expired.", false);
            return;
          }
          if (!res.ok) {
            startPresence();
            return;
          }
          const data = (await res.json().catch(() => null)) as {
            authenticated?: boolean;
          } | null;
          if (epoch !== authEpoch || snapshot.phase !== "unlocked") return;
          if (data?.authenticated === false) {
            resetToLocked("Relay session expired.", false);
            return;
          }
          startPresence();
        })
        .catch(() => {
          if (epoch === authEpoch && snapshot.phase === "unlocked") {
            startPresence();
          }
        });
    }, delay);
  };
};

const resolveMachineId = (hostId: string): string => {
  if (snapshot.phase !== "unlocked") {
    throw new Error("Relay is locked.");
  }
  if (hostId !== LOCAL_HOST_ID) return hostId;
  const target = snapshot.selectedMachineId ?? machineIdFromUrl();
  if (!target) {
    throw new Error("No online host selected.");
  }
  return target;
};

const getOrCreateTunnel = (machineId: string): ActiveTunnel => {
  if (snapshot.phase !== "unlocked") {
    throw new Error("Relay is locked.");
  }
  const existing = tunnels.get(machineId);
  if (existing && existing.ws.readyState <= 1) return existing;

  const machine = snapshot.machines.find((m) => m.id === machineId);
  const url = new URL(
    `/relay/ws/client/${encodeURIComponent(machineId)}`,
    window.location.origin,
  );
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  const ws = new WebSocket(url.href);
  const outbox: string[] = [];

  const session = createRelayClientSession({
    machineId,
    expectedIdentity: machine
      ? {
          hostId: machine.id,
          publicKey: machine.publicKey,
          fingerprint: machine.fingerprint,
        }
      : { hostId: machineId },
    sendFrame: (frame) => {
      const encoded = JSON.stringify(frame);
      if (ws.readyState === 1) ws.send(encoded);
      else outbox.push(encoded);
    },
    onClose: () => {
      if (tunnels.get(machineId)?.session === session) {
        tunnels.delete(machineId);
      }
    },
  });

  ws.onopen = () => {
    for (const raw of outbox.splice(0)) {
      if (ws.readyState === 1) ws.send(raw);
    }
  };

  ws.onmessage = (event) => {
    try {
      session.receiveFrame(JSON.parse(String(event.data)));
    } catch {
      // Ignore.
    }
  };

  ws.onclose = () => {
    if (tunnels.get(machineId)?.ws === ws) {
      tunnels.delete(machineId);
    }
    session.close("Relay connection closed.");
  };

  ws.onerror = () => {
    if (tunnels.get(machineId)?.ws === ws) {
      tunnels.delete(machineId);
    }
    session.close("Relay connection error.");
  };

  const entry: ActiveTunnel = { machineId, ws, session };
  tunnels.set(machineId, entry);
  return entry;
};

/** Whether this browser page is unlocked against a relay (not desktop). */
export const isWebRelayMode = (): boolean =>
  getClientPlatform().kind === "web" && snapshot.phase === "unlocked";

/** Executes an E2EE HTTP/SSE request to `hostId` over the browser's relay tunnel. */
export const webRelayFetch = async (
  hostId: string,
  path: string,
  init: RequestInit = {},
): Promise<Response> => {
  const machineId = resolveMachineId(hostId);
  const tunnel = getOrCreateTunnel(machineId);
  return tunnel.session.fetch(path, init);
};

/** Opens an E2EE tunneled host-socket to `hostId` over the browser's relay tunnel. */
export const webRelayOpenSocket = (
  hostId: string,
  path: string,
): HostSocketTransport => {
  const machineId = resolveMachineId(hostId);
  const tunnel = getOrCreateTunnel(machineId);
  return tunnel.session.openSocket(path) as unknown as HostSocketTransport;
};

const fetchMachines = async (): Promise<RelayMachineInfo[] | null> => {
  const res = await fetch("/relay/machines", {
    credentials: "same-origin",
  });
  if (res.status === 401 || res.status === 403) return null;
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(
      typeof data?.error === "string"
        ? data.error
        : `Could not load hosts (${res.status}).`,
    );
  }
  const data = (await res.json().catch(() => ({}))) as {
    machines?: RelayMachineInfo[];
  };
  return Array.isArray(data.machines) ? data.machines : [];
};

const clearServerCookieBestEffort = () =>
  fetch("/relay/auth/lock", {
    method: "POST",
    credentials: "same-origin",
    body: "{}",
  }).catch(() => {});

export const webRelay = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  getSnapshot: () => snapshot,

  async bootstrap() {
    if (getClientPlatform().kind !== "web" || initialized) return;
    initialized = true;
    const epoch = ++authEpoch;
    updateSnapshot({ phase: "checking", error: null });
    try {
      const statusRes = await fetch("/relay/auth/status", {
        credentials: "same-origin",
      });
      if (epoch !== authEpoch) return;
      if (statusRes.status === 401 || statusRes.status === 403) {
        updateSnapshot({
          phase: "locked",
          machines: [],
          selectedMachineId: null,
          error: null,
        });
        return;
      }
      if (!statusRes.ok) {
        updateSnapshot({
          phase: "locked",
          machines: [],
          selectedMachineId: null,
          error: `Relay unavailable (${statusRes.status}).`,
        });
        return;
      }
      const statusData = (await statusRes.json().catch(() => ({}))) as {
        authenticated?: boolean;
      };
      if (epoch !== authEpoch) return;
      if (!statusData.authenticated) {
        updateSnapshot({
          phase: "locked",
          machines: [],
          selectedMachineId: null,
          error: null,
        });
        return;
      }
      const machines = await fetchMachines();
      if (epoch !== authEpoch) return;
      if (machines === null) {
        updateSnapshot({
          phase: "locked",
          machines: [],
          selectedMachineId: null,
          error: null,
        });
        return;
      }
      const selectedMachineId = pickDefaultMachine(machines, null);
      updateSnapshot({
        phase: "unlocked",
        machines,
        selectedMachineId,
        error: null,
      });
      syncUrlToMachine(selectedMachineId);
      startPresence();
    } catch (error) {
      if (epoch !== authEpoch) return;
      updateSnapshot({
        phase: "locked",
        machines: [],
        selectedMachineId: null,
        error:
          error instanceof Error ? error.message : "Could not reach relay.",
      });
    }
  },

  async unlock(key: string) {
    const trimmed = key.trim();
    if (!trimmed) {
      throw new Error("API key is required.");
    }
    const epoch = ++authEpoch;
    const res = await fetch("/relay/auth/unlock", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: trimmed }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        typeof data?.error === "string"
          ? data.error
          : "Could not unlock relay.",
      );
    }
    if (epoch !== authEpoch) {
      void clearServerCookieBestEffort();
      return;
    }
    let machines: RelayMachineInfo[] | null;
    try {
      machines = await fetchMachines();
    } catch (error) {
      void clearServerCookieBestEffort();
      throw error;
    }
    if (epoch !== authEpoch) {
      void clearServerCookieBestEffort();
      return;
    }
    if (machines === null) {
      void clearServerCookieBestEffort();
      throw new Error("Relay session was rejected. Try again.");
    }
    const selectedMachineId = pickDefaultMachine(machines, null);
    updateSnapshot({
      phase: "unlocked",
      machines,
      selectedMachineId,
      error: null,
    });
    syncUrlToMachine(selectedMachineId);
    startPresence();
  },

  async lock() {
    // Transition synchronously first so no new tunnels can open while the
    // server-side cookie revocation request is in flight.
    resetToLocked(null, true);
    let res: Response;
    try {
      res = await fetch("/relay/auth/lock", {
        method: "POST",
        credentials: "same-origin",
        body: "{}",
      });
    } catch {
      const message = "Could not clear relay session. Check your connection.";
      updateSnapshot({ error: message });
      throw new Error(message);
    }
    if (!res.ok) {
      const message = `Could not clear relay session (${res.status}).`;
      updateSnapshot({ error: message });
      throw new Error(message);
    }
  },

  selectMachine(machineId: string) {
    if (snapshot.selectedMachineId === machineId) return;
    updateSnapshot({ selectedMachineId: machineId });
    syncUrlToMachine(machineId);
  },
};

export const useWebRelay = () =>
  useSyncExternalStore(
    webRelay.subscribe,
    webRelay.getSnapshot,
    webRelay.getSnapshot,
  );
