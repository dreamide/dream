// Live WebSocket routing hub for @dream/relay.
//
// Bridges opaque E2EE tunnel frames between a user's authenticated clients
// (browser or desktop) and their online machines (dream-host outbound WS),
// plus pushes real-time machine online/offline presence updates. The hub
// never inspects or decrypts tunnel payloads.

import { randomUUID } from "node:crypto";

/**
 * @param {{
 *   onTouchMachine?: (machineId: string) => string,
 *   listMachinesForUser?: (userId: string) => Array<Record<string, unknown>>,
 * }} [options]
 */
export function createRelayHub({
  onTouchMachine = () => new Date().toISOString(),
  listMachinesForUser = () => [],
} = {}) {
  /** @type {Map<string, { ws: import("ws").WebSocket, userId: string, clientIds: Set<string> }>} */
  const hosts = new Map();
  /** @type {Map<string, { ws: import("ws").WebSocket, userId: string, machineId: string }>} */
  const clients = new Map();
  /** @type {Map<string, Set<import("ws").WebSocket>>} */
  const presence = new Map();

  const sendJson = (
    /** @type {import("ws").WebSocket} */ ws,
    /** @type {Record<string, unknown>} */ payload,
  ) => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  };

  const broadcastPresence = (
    /** @type {string} */ userId,
    /** @type {Record<string, unknown>} */ event,
  ) => {
    const subs = presence.get(userId);
    if (!subs) return;
    const raw = JSON.stringify(event);
    for (const ws of subs) {
      if (ws.readyState === 1) ws.send(raw);
    }
  };

  const isMachineOnline = (/** @type {string} */ machineId) => {
    const entry = hosts.get(machineId);
    return Boolean(entry && entry.ws.readyState === 1);
  };

  const detachClient = (
    /** @type {string} */ connId,
    /** @type {boolean} */ notifyHost,
  ) => {
    const client = clients.get(connId);
    if (!client) return;
    clients.delete(connId);
    const host = hosts.get(client.machineId);
    if (host) {
      host.clientIds.delete(connId);
      if (notifyHost) {
        sendJson(host.ws, { t: "client_close", c: connId });
      }
    }
  };

  return {
    isMachineOnline,

    /** Notify a user's open clients that their machine list changed. */
    notifyMachinesChanged(/** @type {string} */ userId) {
      const machines = listMachinesForUser(userId).map((m) => ({
        ...m,
        online: isMachineOnline(String(m.id)),
      }));
      broadcastPresence(userId, { t: "machines", machines });
    },

    /** Force-disconnects a machine (e.g. when deleted/revoked). */
    disconnectMachine(/** @type {string} */ machineId) {
      const host = hosts.get(machineId);
      if (!host) return;
      hosts.delete(machineId);
      for (const connId of [...host.clientIds]) {
        const client = clients.get(connId);
        clients.delete(connId);
        if (client && client.ws.readyState === 1) {
          client.ws.close(4401, "Machine disconnected.");
        }
      }
      host.clientIds.clear();
      if (host.ws.readyState === 1) {
        host.ws.close(4401, "Machine revoked.");
      }
      const lastSeenAt = onTouchMachine(machineId);
      broadcastPresence(host.userId, {
        t: "machine_status",
        machineId,
        online: false,
        lastSeenAt,
      });
    },

    /**
     * Attaches an authenticated `dream-host` outbound WebSocket.
     * @param {{ machineId: string, userId: string, ws: import("ws").WebSocket }} conn
     */
    attachHost({ machineId, userId, ws }) {
      // Replace any stale socket for the same machine cleanly.
      const previous = hosts.get(machineId);
      if (previous && previous.ws !== ws) {
        for (const connId of [...previous.clientIds]) {
          const client = clients.get(connId);
          clients.delete(connId);
          if (client && client.ws.readyState === 1) {
            client.ws.close(1012, "Machine reconnected.");
          }
        }
        previous.clientIds.clear();
        try {
          previous.ws.close(4000, "Replaced by newer connection.");
        } catch {
          // Ignore.
        }
      }

      const record = { ws, userId, clientIds: new Set() };
      hosts.set(machineId, record);
      const lastSeenAt = onTouchMachine(machineId);
      broadcastPresence(userId, {
        t: "machine_status",
        machineId,
        online: true,
        lastSeenAt,
      });

      ws.on("message", (raw) => {
        let msg;
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (msg?.t === "ping") {
          onTouchMachine(machineId);
          sendJson(ws, { t: "pong", ts: msg.ts });
          return;
        }
        if (msg?.t === "frame" && typeof msg.c === "string" && msg.p) {
          const client = clients.get(msg.c);
          if (client && client.machineId === machineId) {
            sendJson(client.ws, msg.p);
          }
          return;
        }
        if (msg?.t === "client_close" && typeof msg.c === "string") {
          const client = clients.get(msg.c);
          if (client && client.machineId === machineId) {
            detachClient(msg.c, false);
            if (client.ws.readyState === 1) {
              client.ws.close(1000, "Closed by host.");
            }
          }
        }
      });

      const onEnd = () => {
        if (hosts.get(machineId) !== record) return;
        hosts.delete(machineId);
        for (const connId of [...record.clientIds]) {
          const client = clients.get(connId);
          clients.delete(connId);
          if (client && client.ws.readyState === 1) {
            client.ws.close(1012, "Machine went offline.");
          }
        }
        record.clientIds.clear();
        const seen = onTouchMachine(machineId);
        broadcastPresence(userId, {
          t: "machine_status",
          machineId,
          online: false,
          lastSeenAt: seen,
        });
      };

      ws.once("close", onEnd);
      ws.once("error", onEnd);
    },

    /**
     * Attaches an authenticated client WebSocket targeting `machineId`.
     * @param {{ machineId: string, userId: string, ws: import("ws").WebSocket }} conn
     */
    attachClient({ machineId, userId, ws }) {
      const host = hosts.get(machineId);
      if (!host || host.userId !== userId || host.ws.readyState !== 1) {
        ws.close(4404, "Machine is offline.");
        return;
      }
      const connId = randomUUID();
      clients.set(connId, { ws, userId, machineId });
      host.clientIds.add(connId);
      sendJson(host.ws, { t: "client_open", c: connId });

      ws.on("message", (raw) => {
        let payload;
        try {
          payload = JSON.parse(String(raw));
        } catch {
          return;
        }
        const currentHost = hosts.get(machineId);
        if (!currentHost || currentHost.ws.readyState !== 1) {
          ws.close(1012, "Machine went offline.");
          return;
        }
        sendJson(currentHost.ws, { t: "frame", c: connId, p: payload });
      });

      const onEnd = () => detachClient(connId, true);
      ws.once("close", onEnd);
      ws.once("error", onEnd);
    },

    /**
     * Attaches a user presence WebSocket that receives live machine status.
     * @param {{ userId: string, ws: import("ws").WebSocket }} conn
     */
    attachPresence({ userId, ws }) {
      let set = presence.get(userId);
      if (!set) {
        set = new Set();
        presence.set(userId, set);
      }
      set.add(ws);
      const machines = listMachinesForUser(userId).map((m) => ({
        ...m,
        online: isMachineOnline(String(m.id)),
      }));
      sendJson(ws, { t: "machines", machines });

      const onEnd = () => {
        set?.delete(ws);
        if (set && set.size === 0) presence.delete(userId);
      };
      ws.once("close", onEnd);
      ws.once("error", onEnd);
    },

    closeAll() {
      for (const host of hosts.values()) {
        try {
          host.ws.close(1001, "Relay shutting down.");
        } catch {
          // Ignore.
        }
      }
      hosts.clear();
      for (const client of clients.values()) {
        try {
          client.ws.close(1001, "Relay shutting down.");
        } catch {
          // Ignore.
        }
      }
      clients.clear();
      for (const set of presence.values()) {
        for (const ws of set) {
          try {
            ws.close(1001, "Relay shutting down.");
          } catch {
            // Ignore.
          }
        }
      }
      presence.clear();
    },
  };
}
