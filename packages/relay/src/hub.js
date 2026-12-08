// @ts-check
// Live WebSocket routing hub for @dream/relay.
//
// Bridges opaque E2EE tunnel frames between authenticated clients (browser,
// desktop, or bespoke clients) and online machines (dream-host outbound WS),
// plus pushes real-time machine online/offline presence updates. The hub
// never inspects or decrypts tunnel payloads.

import { randomUUID } from "node:crypto";

/**
 * @typedef {{
 *   readyState: number,
 *   send: (data: string) => void,
 *   close: (code?: number, reason?: string) => void,
 *   on: (event: string, listener: (...args: any[]) => void) => void,
 *   once: (event: string, listener: (...args: any[]) => void) => void,
 * }} RelaySocket
 */

/**
 * @param {{
 *   onTouchMachine?: (machineId: string) => string,
 *   listMachines?: () => Array<Record<string, unknown>>,
 * }} [options]
 */
export function createRelayHub({
  onTouchMachine = () => new Date().toISOString(),
  listMachines = () => [],
} = {}) {
  /** @type {Map<string, { ws: RelaySocket, clientIds: Set<string> }>} */
  const hosts = new Map();
  /** @type {Map<string, { ws: RelaySocket, machineId: string }>} */
  const clients = new Map();
  /** @type {Set<RelaySocket>} */
  const presence = new Set();

  const sendJson = (
    /** @type {RelaySocket} */ ws,
    /** @type {Record<string, unknown>} */ payload,
  ) => {
    if (ws.readyState === 1) {
      ws.send(JSON.stringify(payload));
    }
  };

  const broadcastPresence = (/** @type {Record<string, unknown>} */ event) => {
    if (presence.size === 0) return;
    const raw = JSON.stringify(event);
    for (const ws of presence) {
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

    /** Notify open presence clients that the machine list changed. */
    notifyMachinesChanged() {
      const machines = listMachines().map((m) => ({
        ...m,
        online: isMachineOnline(String(m.id)),
      }));
      broadcastPresence({ t: "machines", machines });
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
      broadcastPresence({
        t: "machine_status",
        machineId,
        online: false,
        lastSeenAt,
      });
    },

    /**
     * Attaches an authenticated `dream-host` outbound WebSocket.
     * @param {{ machineId: string, ws: RelaySocket }} conn
     */
    attachHost({ machineId, ws }) {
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

      const record = { ws, clientIds: new Set() };
      hosts.set(machineId, record);
      const lastSeenAt = onTouchMachine(machineId);
      broadcastPresence({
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
        broadcastPresence({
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
     * @param {{ machineId: string, ws: RelaySocket }} conn
     */
    attachClient({ machineId, ws }) {
      const host = hosts.get(machineId);
      if (!host || host.ws.readyState !== 1) {
        ws.close(4404, "Machine is offline.");
        return;
      }
      const connId = randomUUID();
      clients.set(connId, { ws, machineId });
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
     * Attaches a presence WebSocket that receives live machine status.
     * @param {{ ws: RelaySocket }} conn
     */
    attachPresence({ ws }) {
      presence.add(ws);
      const machines = listMachines().map((m) => ({
        ...m,
        online: isMachineOnline(String(m.id)),
      }));
      sendJson(ws, { t: "machines", machines });

      const onEnd = () => {
        presence.delete(ws);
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
      for (const ws of presence) {
        try {
          ws.close(1001, "Relay shutting down.");
        } catch {
          // Ignore.
        }
      }
      presence.clear();
    },
  };
}
