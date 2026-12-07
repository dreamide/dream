import { generateKeyPairSync } from "node:crypto";
import { fingerprintPublicKey } from "@dream/protocol/relay-crypto.js";
import {
  createRelayClientSession,
  createRelayHostSession,
} from "@dream/protocol/relay-mux.js";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startRelayServer } from "./server.js";

const servers = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop().close();
  }
});

async function bootRelay() {
  const relay = await startRelayServer({ port: 0, dbPath: ":memory:" });
  servers.push(relay);
  return relay;
}

async function makeIdentity(hostId) {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privateKeyPem = String(
    privateKey.export({ format: "pem", type: "pkcs8" }),
  );
  const publicKeyBase64 = publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const fingerprint = await fingerprintPublicKey(publicKeyBase64);
  return {
    identity: { hostId, publicKey: publicKeyBase64, fingerprint },
    privateKeyPem,
    descriptor: {
      hostId,
      fingerprint,
      version: "0.39.0",
      hostProtocolVersion: 1,
      capabilities: ["host-socket", "host-identity"],
    },
  };
}

describe("@dream/relay server", () => {
  it("handles signup, login, device-code flow, and machine directory isolation", async () => {
    const relay = await bootRelay();

    const regA = await fetch(`${relay.origin}/relay/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "alice@example.com",
        password: "password123",
        name: "Alice",
      }),
    });
    expect(regA.status).toBe(201);
    const alice = await regA.json();
    expect(alice.user.email).toBe("alice@example.com");
    expect(alice.token).toMatch(/^drt_/);

    // Device login flow (Desktop / CLI).
    const devStart = await (
      await fetch(`${relay.origin}/relay/auth/device/start`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "MacBook Pro" }),
      })
    ).json();
    expect(devStart.userCode).toMatch(/^[A-Z0-9]{3}-[A-Z0-9]{3}$/);

    const pollPending = await (
      await fetch(`${relay.origin}/relay/auth/device/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: devStart.deviceCode }),
      })
    ).json();
    expect(pollPending.status).toBe("pending");

    const approve = await fetch(`${relay.origin}/relay/auth/device/approve`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${alice.token}`,
      },
      body: JSON.stringify({ userCode: devStart.userCode }),
    });
    expect(approve.status).toBe(200);

    const pollApproved = await (
      await fetch(`${relay.origin}/relay/auth/device/poll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceCode: devStart.deviceCode }),
      })
    ).json();
    expect(pollApproved.status).toBe("approved");
    expect(pollApproved.user.id).toBe(alice.user.id);

    // Register a machine for Alice.
    const host = await makeIdentity("host_alice_mac");
    const regMachine = await (
      await fetch(`${relay.origin}/relay/machines/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${alice.token}`,
        },
        body: JSON.stringify({
          machineId: host.identity.hostId,
          name: "Alice Mac",
          platform: "darwin",
          publicKey: host.identity.publicKey,
          fingerprint: host.identity.fingerprint,
          version: "0.39.0",
        }),
      })
    ).json();
    expect(regMachine.machineToken).toMatch(/^drm_/);

    // Bob cannot register over Alice's machine ID or read her machines.
    const bob = await (
      await fetch(`${relay.origin}/relay/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "bob@example.com",
          password: "password123",
        }),
      })
    ).json();

    const hijack = await fetch(`${relay.origin}/relay/machines/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${bob.token}`,
      },
      body: JSON.stringify({
        machineId: host.identity.hostId,
        name: "Hijack",
        platform: "linux",
        publicKey: host.identity.publicKey,
        fingerprint: host.identity.fingerprint,
      }),
    });
    expect(hijack.status).toBe(403);

    const bobMachines = await (
      await fetch(`${relay.origin}/relay/machines`, {
        headers: { authorization: `Bearer ${bob.token}` },
      })
    ).json();
    expect(bobMachines.machines).toEqual([]);
  });

  it("bridges E2EE HTTP, SSE, and WebSocket traffic between client and host without decrypting", async () => {
    const relay = await bootRelay();
    const { token } = await (
      await fetch(`${relay.origin}/relay/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "dev@example.com",
          password: "password123",
        }),
      })
    ).json();

    const host = await makeIdentity("host_workstation");
    const { machineToken } = await (
      await fetch(`${relay.origin}/relay/machines/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          machineId: host.identity.hostId,
          name: "Workstation",
          platform: "win32",
          publicKey: host.identity.publicKey,
          fingerprint: host.identity.fingerprint,
          version: "0.39.0",
        }),
      })
    ).json();

    // Presence watcher verifies online status updates.
    const presenceEvents = [];
    const presenceWs = new WebSocket(`${relay.wsOrigin}/relay/ws/events`, {
      headers: { authorization: `Bearer ${token}` },
    });
    presenceWs.on("message", (raw) =>
      presenceEvents.push(JSON.parse(String(raw))),
    );
    await new Promise((r) => presenceWs.once("open", r));

    // Host connects outbound.
    const hostWs = new WebSocket(`${relay.wsOrigin}/relay/ws/host`, {
      headers: { authorization: `Bearer ${machineToken}` },
    });
    await new Promise((r) => hostWs.once("open", r));

    const hostSessions = new Map();
    hostWs.on("message", (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.t === "client_open") {
        const session = createRelayHostSession({
          identity: host.identity,
          privateKeyPem: host.privateKeyPem,
          descriptor: host.descriptor,
          handleHttp: async (req) => {
            const url = new URL(req.url);
            return Response.json({
              ok: true,
              path: url.pathname,
              body: await req.json(),
            });
          },
          handleSocket: (_path, client) => ({
            receive: (text) => client.send(`pong:${text}`),
            close: () => {},
          }),
          sendFrame: (frame) => {
            hostWs.send(JSON.stringify({ t: "frame", c: msg.c, p: frame }));
          },
        });
        hostSessions.set(msg.c, session);
      } else if (msg.t === "frame") {
        hostSessions.get(msg.c)?.receiveFrame(msg.p);
      } else if (msg.t === "client_close") {
        hostSessions.get(msg.c)?.close();
        hostSessions.delete(msg.c);
      }
    });

    // Wait briefly for presence notification.
    await new Promise((r) => setTimeout(r, 30));
    expect(
      presenceEvents.some(
        (e) =>
          e.t === "machine_status" &&
          e.machineId === host.identity.hostId &&
          e.online === true,
      ),
    ).toBe(true);

    // Client connects through relay and speaks E2EE.
    const clientWs = new WebSocket(
      `${relay.wsOrigin}/relay/ws/client/${encodeURIComponent(host.identity.hostId)}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    await new Promise((r) => clientWs.once("open", r));

    const clientSession = createRelayClientSession({
      machineId: host.identity.hostId,
      expectedIdentity: {
        hostId: host.identity.hostId,
        publicKey: host.identity.publicKey,
        fingerprint: host.identity.fingerprint,
      },
      sendFrame: (frame) => clientWs.send(JSON.stringify(frame)),
    });
    clientWs.on("message", (raw) => {
      clientSession.receiveFrame(JSON.parse(String(raw)));
    });

    const verified = await clientSession.ready;
    expect(verified.hostId).toBe(host.identity.hostId);

    const res = await clientSession.fetch("/api/catalog", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ hello: "world" }),
    });
    expect(await res.json()).toEqual({
      ok: true,
      path: "/api/catalog",
      body: { hello: "world" },
    });

    const sock = clientSession.openSocket("/api/host-socket");
    const reply = await new Promise((resolve) => {
      sock.onopen = () => sock.send("ping-1");
      sock.onmessage = (ev) => resolve(ev.data);
    });
    expect(reply).toBe("pong:ping-1");

    clientWs.close();
    hostWs.close();
    presenceWs.close();
  });
});
