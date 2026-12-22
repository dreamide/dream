/**
 * Browser-side personal relay runtime: manages API-key unlock cookies,
 * real-time host presence (`/relay/ws/events`), URL routing (`/m/:machineId`),
 * and end-to-end encrypted tunnels (`createRelayClientSession`) per host.
 *
 * Exposed to Connection runtime as a transport adapter via `ClientPlatform`
 * (`src/lib/connections/platform.ts`), never via ambient checks across callers.
 */
import { describeFetchError } from "@dream/protocol/fetch-error.js";
import { createRelayClientSession } from "@dream/protocol/relay-mux.js";
import { useSyncExternalStore } from "react";
import type { RelayMachineInfo } from "@/types/ide";
import { getDesktopApi } from "../electron";
import { LOCAL_HOST_ID } from "../host-routing";
import type { HostSocketTransport } from "../host-socket";

export type WebRelayPhase = "checking" | "locked" | "unlocked" | "unavailable";

export interface WebRelaySnapshot {
  phase: WebRelayPhase;
  machines: RelayMachineInfo[];
  selectedMachineId: string | null;
  error: string | null;
}

interface ActiveTunnel {
  machineId: string;
  hostIds: Set<string>;
  ws: WebSocket;
  session: ReturnType<typeof createRelayClientSession>;
}

export interface WebRelayOptions {
  isWeb?: () => boolean;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: (url: string) => WebSocket;
  getLocation?: () => { origin: string; pathname: string } | null;
  replacePath?: (path: string) => void;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  onTunnelClosed?: (hostId: string, error?: Error) => void;
  onMachineIdentityChanged?: (hostId: string) => void;
}

export interface WebRelayClient {
  subscribe(listener: () => void): () => void;
  getSnapshot(): WebRelaySnapshot;
  isUnlocked(): boolean;
  canReach(hostId: string): boolean;
  /** The workspace bound to this page survives session expiry. */
  workspaceMachineId(): string | null;
  selectedMachine(): RelayMachineInfo | null;
  bootstrap(): Promise<void>;
  unlock(key: string): Promise<void>;
  lock(): Promise<void>;
  selectMachine(machineId: string): void;
  fetch(hostId: string, path: string, init?: RequestInit): Promise<Response>;
  openSocket(
    hostId: string,
    path: string,
    ticket?: string,
  ): HostSocketTransport;
}

const PRESENCE_BACKOFF_MS = [3_000, 6_000, 12_000, 24_000, 30_000];

const defaultLocation = () =>
  typeof window === "undefined"
    ? null
    : { origin: window.location.origin, pathname: window.location.pathname };

const defaultReplacePath = (target: string) => {
  if (typeof window === "undefined") return;
  if (window.location.pathname !== target) {
    window.history.replaceState(null, "", target);
  }
};

export const createWebRelay = ({
  isWeb = () => typeof window !== "undefined" && getDesktopApi() === null,
  fetchImpl = (...args) => fetch(...args),
  WebSocketImpl = (url: string) => new WebSocket(url),
  getLocation = defaultLocation,
  replacePath = defaultReplacePath,
  setTimer = (callback, ms) => setTimeout(callback, ms),
  clearTimer = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  onTunnelClosed,
  onMachineIdentityChanged,
}: WebRelayOptions = {}): WebRelayClient => {
  const listeners = new Set<() => void>();
  const tunnels = new Map<string, ActiveTunnel>();
  let presenceWs: WebSocket | null = null;
  let presenceReconnectTimer: unknown = null;
  let presenceAttempt = 0;
  let initialized = false;
  // A hydrated document owns one workspace, including when presence drops
  // or an expired relay session is unlocked again.
  let workspaceMachine: string | null = null;
  let authEpoch = 0;
  let closingTunnelsIntentionally = false;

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
    const next = { ...snapshot, ...patch };
    if (next.phase === "unlocked") {
      if (workspaceMachine && next.selectedMachineId !== workspaceMachine) {
        next.selectedMachineId = workspaceMachine;
      }
      if (
        next.machines.some((m) => m.id === next.selectedMachineId && m.online)
      )
        workspaceMachine = next.selectedMachineId;
    }
    snapshot = next;
    emit();
  };

  const machineIdFromUrl = (): string | null => {
    const loc = getLocation();
    if (!loc) return null;
    const match = loc.pathname.match(/^\/m\/([^/]+)/);
    if (!match) return null;
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return null;
    }
  };

  const syncUrlToMachine = () => {
    const machineId = snapshot.selectedMachineId;
    const target = machineId ? `/m/${encodeURIComponent(machineId)}` : "/";
    replacePath(target);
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
    closingTunnelsIntentionally = true;
    try {
      for (const entry of tunnels.values()) {
        entry.session.close(reason);
        try {
          entry.ws.close();
        } catch {
          // Ignore.
        }
      }
      tunnels.clear();
    } finally {
      closingTunnelsIntentionally = false;
    }
  };

  const stopPresence = () => {
    presenceAttempt = 0;
    if (presenceReconnectTimer !== null) {
      clearTimer(presenceReconnectTimer);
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
    if (clearUrl) syncUrlToMachine();
  };

  const startPresence = () => {
    const loc = getLocation();
    if (!loc || presenceWs) return;
    const epoch = authEpoch;
    const url = new URL("/relay/ws/events", loc.origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const ws = WebSocketImpl(url.href);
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
          const prevSelected = snapshot.machines.find(
            (m) => m.id === snapshot.selectedMachineId,
          );
          const machines = msg.machines as RelayMachineInfo[];
          const selectedMachineId = pickDefaultMachine(
            machines,
            snapshot.selectedMachineId,
          );
          const nextSelected = machines.find((m) => m.id === selectedMachineId);
          updateSnapshot({ machines, selectedMachineId });
          syncUrlToMachine();
          if (
            prevSelected &&
            nextSelected &&
            prevSelected.id === nextSelected.id &&
            (prevSelected.publicKey !== nextSelected.publicKey ||
              prevSelected.fingerprint !== nextSelected.fingerprint)
          ) {
            onMachineIdentityChanged?.(LOCAL_HOST_ID);
          }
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
      presenceReconnectTimer = setTimer(() => {
        presenceReconnectTimer = null;
        if (epoch !== authEpoch || snapshot.phase !== "unlocked") return;
        void fetchImpl("/relay/auth/status", { credentials: "same-origin" })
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

  const onlineMachineId = (hostId: string) => {
    if (snapshot.phase !== "unlocked") return null;
    const id = hostId === LOCAL_HOST_ID ? snapshot.selectedMachineId : hostId;
    return (
      snapshot.machines.find((machine) => machine.id === id && machine.online)
        ?.id ?? null
    );
  };
  const resolveMachineId = (hostId: string): string => {
    if (snapshot.phase !== "unlocked") {
      throw new Error("Relay is locked.");
    }
    const target = onlineMachineId(hostId);
    if (!target) {
      throw new Error("No online host selected.");
    }
    return target;
  };

  const getOrCreateTunnel = (
    machineId: string,
    reportedHostId: string,
  ): ActiveTunnel => {
    if (snapshot.phase !== "unlocked") {
      throw new Error("Relay is locked.");
    }
    const existing = tunnels.get(machineId);
    if (existing && existing.ws.readyState <= 1) {
      existing.hostIds.add(reportedHostId);
      return existing;
    }

    const loc = getLocation();
    if (!loc) {
      throw new Error("Relay requires a browser location.");
    }
    const machine = snapshot.machines.find((m) => m.id === machineId);
    const url = new URL(
      `/relay/ws/client/${encodeURIComponent(machineId)}`,
      loc.origin,
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

    const ws = WebSocketImpl(url.href);
    const outbox: string[] = [];
    const hostIds = new Set<string>([reportedHostId]);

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
      onClose: (reason) => {
        if (tunnels.get(machineId)?.session === session) {
          tunnels.delete(machineId);
        }
        try {
          if (ws.readyState <= 1) ws.close();
        } catch {
          // Ignore.
        }
        if (!closingTunnelsIntentionally) {
          for (const id of hostIds) {
            onTunnelClosed?.(id, reason);
          }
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

    const entry: ActiveTunnel = { hostIds, machineId, ws, session };
    tunnels.set(machineId, entry);
    return entry;
  };

  const fetchMachines = async (): Promise<RelayMachineInfo[] | null> => {
    let res: Response;
    try {
      res = await fetchImpl("/relay/machines", {
        credentials: "same-origin",
      });
    } catch (error) {
      throw new Error(`Could not reach relay: ${describeFetchError(error)}.`, {
        cause: error,
      });
    }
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
    fetchImpl("/relay/auth/lock", {
      method: "POST",
      credentials: "same-origin",
      body: "{}",
    }).catch(() => {});

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getSnapshot: () => snapshot,

    canReach: (hostId) => onlineMachineId(hostId) !== null,
    isUnlocked: () => isWeb() && snapshot.phase === "unlocked",

    workspaceMachineId: () => workspaceMachine,
    selectedMachine: () => {
      if (snapshot.phase !== "unlocked") return null;
      const target = snapshot.selectedMachineId ?? machineIdFromUrl();
      return target
        ? (snapshot.machines.find((m) => m.id === target) ?? null)
        : null;
    },

    async bootstrap() {
      if (!isWeb() || initialized) return;
      initialized = true;
      const epoch = ++authEpoch;
      updateSnapshot({ phase: "checking", error: null });
      try {
        let statusRes: Response;
        try {
          statusRes = await fetchImpl("/relay/auth/status", {
            credentials: "same-origin",
          });
        } catch (error) {
          throw new Error(
            `Could not reach relay: ${describeFetchError(error)}.`,
            { cause: error },
          );
        }
        if (epoch !== authEpoch) return;
        if (statusRes.status === 404) {
          updateSnapshot({
            phase: "unavailable",
            machines: [],
            selectedMachineId: null,
            error: null,
          });
          return;
        }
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
        // A direct paired host's static asset server answers `/relay/auth/status`
        // with index.html (200 text/html); recognize that as a non-relay origin.
        const contentType = statusRes.headers.get("content-type") ?? "";
        const body = await statusRes.text();
        if (epoch !== authEpoch) return;
        if (
          contentType.toLowerCase().includes("text/html") ||
          ((!contentType || contentType.toLowerCase().includes("text/plain")) &&
            /^\s*(?:<!doctype html|<html\b)/i.test(body))
        ) {
          updateSnapshot({
            phase: "unavailable",
            machines: [],
            selectedMachineId: null,
            error: null,
          });
          return;
        }
        const statusData = JSON.parse(body) as {
          authenticated?: boolean;
        } | null;
        if (!statusData || typeof statusData.authenticated !== "boolean") {
          throw new Error("Invalid Relay session response.");
        }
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
        syncUrlToMachine();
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

    async unlock(key) {
      const trimmed = key.trim();
      if (!trimmed) {
        throw new Error("API key is required.");
      }
      const epoch = ++authEpoch;
      let res: Response;
      try {
        res = await fetchImpl("/relay/auth/unlock", {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key: trimmed }),
        });
      } catch (error) {
        throw new Error(
          `Could not reach relay: ${describeFetchError(error)}.`,
          { cause: error },
        );
      }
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
      syncUrlToMachine();
      startPresence();
    },

    async lock() {
      // Transition synchronously first so no new tunnels can open while the
      // server-side cookie revocation request is in flight.
      resetToLocked(null, true);
      let res: Response;
      try {
        res = await fetchImpl("/relay/auth/lock", {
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

    selectMachine(machineId) {
      if (snapshot.selectedMachineId === machineId) return;
      if (workspaceMachine && workspaceMachine !== machineId) {
        window.location.assign(`/m/${encodeURIComponent(machineId)}`);
        return;
      }
      updateSnapshot({ selectedMachineId: machineId });
      syncUrlToMachine();
    },

    async fetch(hostId, path, init = {}) {
      const machineId = resolveMachineId(hostId);
      const tunnel = getOrCreateTunnel(machineId, hostId);
      return tunnel.session.fetch(path, init);
    },

    openSocket(hostId, path, ticket) {
      const machineId = resolveMachineId(hostId);
      const tunnel = getOrCreateTunnel(machineId, hostId);
      const socketPath = ticket
        ? `${path}?ticket=${encodeURIComponent(ticket)}`
        : path;
      return tunnel.session.openSocket(
        socketPath,
      ) as unknown as HostSocketTransport;
    },
  };
};

/**
 * Default browser relay instance; late-bound tunnel/identity handlers are
 * wired by `runtime.ts` to report drops, refusals, and host key rotations.
 */
let tunnelClosedHandler: ((hostId: string, error?: Error) => void) | null =
  null;
let machineIdentityChangedHandler: ((hostId: string) => void) | null = null;

export const setWebRelayTunnelClosedHandler = (
  handler: ((hostId: string, error?: Error) => void) | null,
) => {
  tunnelClosedHandler = handler;
};

export const setWebRelayMachineIdentityChangedHandler = (
  handler: ((hostId: string) => void) | null,
) => {
  machineIdentityChangedHandler = handler;
};

export const webRelay = createWebRelay({
  onMachineIdentityChanged: (hostId) => machineIdentityChangedHandler?.(hostId),
  onTunnelClosed: (hostId, error) => tunnelClosedHandler?.(hostId, error),
});

export const useWebRelay = () =>
  useSyncExternalStore(
    webRelay.subscribe,
    webRelay.getSnapshot,
    webRelay.getSnapshot,
  );
