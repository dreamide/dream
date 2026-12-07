/**
 * Browser-side Dream Relay runtime: manages account auth, real-time machine
 * presence (`/relay/ws/events`), URL machine routing (`/m/:machineId`), and
 * end-to-end encrypted tunnels (`createRelayClientSession`) per machine.
 *
 * When Dream runs in a browser against `@dream/relay`, `hostFetch` and
 * `hostSocket` transparently route through the active machine's E2EE tunnel.
 */
import { createRelayClientSession } from "@dream/protocol/relay-mux.js";
import { useSyncExternalStore } from "react";
import type { RelayMachineInfo, RelayUserInfo } from "@/types/ide";
import { LOCAL_HOST_ID } from "../host-routing";
import type { HostSocketTransport } from "../host-socket";
import { getClientPlatform } from "./platform";

export type WebRelayPhase = "checking" | "signed_out" | "signed_in";

export interface WebRelaySnapshot {
  phase: WebRelayPhase;
  user: RelayUserInfo | null;
  machines: RelayMachineInfo[];
  selectedMachineId: string | null;
  error: string | null;
}

interface ActiveTunnel {
  machineId: string;
  ws: WebSocket;
  session: ReturnType<typeof createRelayClientSession>;
}

const listeners = new Set<() => void>();
const tunnels = new Map<string, ActiveTunnel>();
let presenceWs: WebSocket | null = null;
let initialized = false;

let snapshot: WebRelaySnapshot = {
  phase: "checking",
  user: null,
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
  return match ? decodeURIComponent(match[1]) : null;
};

const syncUrlToMachine = (machineId: string | null) => {
  if (typeof window === "undefined") return;
  if (window.location.pathname.startsWith("/device")) return;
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

const closeAllTunnels = () => {
  for (const entry of tunnels.values()) {
    entry.session.close("Signed out.");
    try {
      entry.ws.close();
    } catch {
      // Ignore.
    }
  }
  tunnels.clear();
};

const stopPresence = () => {
  if (presenceWs) {
    try {
      presenceWs.close();
    } catch {
      // Ignore.
    }
    presenceWs = null;
  }
};

const startPresence = () => {
  if (typeof window === "undefined" || presenceWs) return;
  const url = new URL("/relay/ws/events", window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const ws = new WebSocket(url.href);
  presenceWs = ws;

  ws.onmessage = (event) => {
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
    if (snapshot.phase === "signed_in") {
      window.setTimeout(() => {
        if (snapshot.phase === "signed_in") startPresence();
      }, 3000);
    }
  };
};

const resolveMachineId = (hostId: string): string => {
  if (hostId !== LOCAL_HOST_ID) return hostId;
  const target = snapshot.selectedMachineId ?? machineIdFromUrl();
  if (!target) {
    throw new Error("No online machine selected.");
  }
  return target;
};

const getOrCreateTunnel = (machineId: string): ActiveTunnel => {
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

/** Whether this browser page is running against Dream Relay (not desktop). */
export const isWebRelayMode = (): boolean =>
  getClientPlatform().kind === "web" && snapshot.phase === "signed_in";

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
    updateSnapshot({ phase: "checking", error: null });
    try {
      const meRes = await fetch("/relay/auth/me", {
        credentials: "same-origin",
      });
      if (!meRes.ok) {
        updateSnapshot({ phase: "signed_out", user: null, machines: [] });
        return;
      }
      const { user } = (await meRes.json()) as { user: RelayUserInfo };
      const machinesRes = await fetch("/relay/machines", {
        credentials: "same-origin",
      });
      const machines: RelayMachineInfo[] = machinesRes.ok
        ? ((await machinesRes.json()).machines ?? [])
        : [];
      const selectedMachineId = pickDefaultMachine(machines, null);
      updateSnapshot({
        phase: "signed_in",
        user,
        machines,
        selectedMachineId,
        error: null,
      });
      syncUrlToMachine(selectedMachineId);
      startPresence();
    } catch (error) {
      updateSnapshot({
        phase: "signed_out",
        error:
          error instanceof Error ? error.message : "Could not reach relay.",
      });
    }
  },

  async login(payload: {
    email: string;
    password: string;
    mode: "login" | "register";
    name?: string;
  }) {
    const endpoint =
      payload.mode === "register"
        ? "/relay/auth/register"
        : "/relay/auth/login";
    const res = await fetch(endpoint, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        typeof data?.error === "string" ? data.error : "Sign in failed.",
      );
    }
    const machinesRes = await fetch("/relay/machines", {
      credentials: "same-origin",
    });
    const machines: RelayMachineInfo[] = machinesRes.ok
      ? ((await machinesRes.json()).machines ?? [])
      : [];
    const selectedMachineId = pickDefaultMachine(machines, null);
    updateSnapshot({
      phase: "signed_in",
      user: data.user,
      machines,
      selectedMachineId,
      error: null,
    });
    syncUrlToMachine(selectedMachineId);
    startPresence();
    return data.user as RelayUserInfo;
  },

  async logout() {
    stopPresence();
    closeAllTunnels();
    await fetch("/relay/auth/logout", {
      method: "POST",
      credentials: "same-origin",
      body: "{}",
    }).catch(() => {});
    updateSnapshot({
      phase: "signed_out",
      user: null,
      machines: [],
      selectedMachineId: null,
    });
    syncUrlToMachine(null);
  },

  async approveDeviceCode(userCode: string) {
    const res = await fetch("/relay/auth/device/approve", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ userCode }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        typeof data?.error === "string"
          ? data.error
          : "Could not approve device code.",
      );
    }
    return data as { ok: true; label: string };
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
