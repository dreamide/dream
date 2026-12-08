import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fingerprintPublicKey } from "@dream/protocol/relay-crypto.js";
import {
  createRelayClientSession,
  createRelayHostSession,
} from "@dream/protocol/relay-mux.js";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startRelayServer } from "./server.js";

const TEST_RELAY_KEY = "drk_test_personal_relay_secret_key_0123456789";
const ROTATED_RELAY_KEY = "drk_rotated_personal_relay_secret_9876543210";

const cleanups = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()();
  }
});

async function bootRelay(overrides = {}) {
  const relay = await startRelayServer({
    relayKey: TEST_RELAY_KEY,
    port: 0,
    dbPath: ":memory:",
    ...overrides,
  });
  cleanups.push(() => relay.close());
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

function wsUpgradeStatus(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once("unexpected-response", (_req, resp) => resolve(resp.statusCode));
    ws.once("open", () => {
      ws.close();
      resolve(101);
    });
    ws.once("error", (err) => {
      if (err.message.includes("Unexpected server response")) return;
      reject(err);
    });
  });
}

describe("@dream/relay server", () => {
  it("requires a valid DREAM_RELAY_KEY to start", async () => {
    await expect(
      startRelayServer({ port: 0, dbPath: ":memory:" }),
    ).rejects.toThrow(/DREAM_RELAY_KEY/);
    await expect(
      startRelayServer({ relayKey: "too-short", port: 0, dbPath: ":memory:" }),
    ).rejects.toThrow(/at least 24/);
    await expect(
      startRelayServer({
        relayKey: "has space inside relay key 1234567890",
        port: 0,
        dbPath: ":memory:",
      }),
    ).rejects.toThrow(/whitespace/);
  });

  it("rejects unauthenticated requests, removes public registration, and supports Bearer + browser unlock cookie auth", async () => {
    const relay = await bootRelay();

    // Public registration endpoint does not exist.
    const reg = await fetch(`${relay.origin}/relay/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "stranger@example.com",
        password: "password123",
      }),
    });
    expect(reg.status).toBe(404);

    // Unauthenticated status and machine list are denied.
    expect(
      await (await fetch(`${relay.origin}/relay/auth/status`)).json(),
    ).toEqual({ authenticated: false });
    expect((await fetch(`${relay.origin}/relay/machines`)).status).toBe(401);
    expect(
      (
        await fetch(`${relay.origin}/relay/machines`, {
          headers: { authorization: "Bearer wrong-key" },
        })
      ).status,
    ).toBe(401);

    // Bearer API key (case-insensitive scheme) authenticates directly.
    expect(
      await (
        await fetch(`${relay.origin}/relay/auth/status`, {
          headers: { authorization: `bearer ${TEST_RELAY_KEY}` },
        })
      ).json(),
    ).toEqual({ authenticated: true });

    const host = await makeIdentity("host_home_mac");
    const regRes = await fetch(`${relay.origin}/relay/machines/register`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TEST_RELAY_KEY}`,
      },
      body: JSON.stringify({
        machineId: host.identity.hostId,
        name: "Home Mac",
        platform: "darwin",
        publicKey: host.identity.publicKey,
        fingerprint: host.identity.fingerprint,
        version: "0.39.0",
      }),
    });
    expect(regRes.status).toBe(200);
    const { machineToken } = await regRes.json();
    expect(machineToken).toMatch(/^drm_/);

    // Browser unlock/lock cookie flow.
    const badUnlock = await fetch(`${relay.origin}/relay/auth/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: "wrong-key" }),
    });
    expect(badUnlock.status).toBe(401);

    const goodUnlock = await fetch(`${relay.origin}/relay/auth/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: TEST_RELAY_KEY }),
    });
    expect(goodUnlock.status).toBe(200);
    const setCookie = goodUnlock.headers.get("set-cookie");
    expect(setCookie).toContain("dream_relay_session=");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=Strict");
    const cookieHeader = setCookie.split(";")[0];

    expect(
      await (
        await fetch(`${relay.origin}/relay/auth/status`, {
          headers: { cookie: cookieHeader },
        })
      ).json(),
    ).toEqual({ authenticated: true });

    // Cookie-authenticated WS checks Origin to prevent cross-site hijacking.
    expect(
      await wsUpgradeStatus(`${relay.wsOrigin}/relay/ws/events`, {
        cookie: cookieHeader,
      }),
    ).toBe(403);
    expect(
      await wsUpgradeStatus(`${relay.wsOrigin}/relay/ws/events`, {
        cookie: cookieHeader,
        origin: "https://evil.example.com",
      }),
    ).toBe(403);
    expect(
      await wsUpgradeStatus(`${relay.wsOrigin}/relay/ws/events`, {
        cookie: cookieHeader,
        origin: relay.origin,
      }),
    ).toBe(101);

    // Malformed percent-encoding in WS path returns 400 without crashing.
    expect(
      await wsUpgradeStatus(`${relay.wsOrigin}/relay/ws/client/%E0`, {
        authorization: `Bearer ${TEST_RELAY_KEY}`,
      }),
    ).toBe(400);

    const machinesRes = await fetch(`${relay.origin}/relay/machines`, {
      headers: { cookie: cookieHeader },
    });
    expect(machinesRes.status).toBe(200);
    const { machines } = await machinesRes.json();
    expect(machines).toHaveLength(1);
    expect(machines[0].id).toBe(host.identity.hostId);
    expect("userId" in machines[0]).toBe(false);

    // Explicit wrong Bearer header does not fall back to a valid cookie.
    const badBearerWithCookie = await fetch(`${relay.origin}/relay/machines`, {
      headers: {
        authorization: "Bearer wrong-key",
        cookie: cookieHeader,
      },
    });
    expect(badBearerWithCookie.status).toBe(401);

    // Lock revokes the browser session cookie.
    const lockRes = await fetch(`${relay.origin}/relay/auth/lock`, {
      method: "POST",
      headers: { cookie: cookieHeader },
    });
    expect(lockRes.status).toBe(200);
    expect(
      (
        await fetch(`${relay.origin}/relay/machines`, {
          headers: { cookie: cookieHeader },
        })
      ).status,
    ).toBe(401);
  });

  it("rate-limits failed unlock and bearer checks without blocking /relay/ws/host", async () => {
    const relay = await bootRelay({
      authRateLimit: { maxFailures: 3, windowMs: 60_000 },
    });

    const host = await makeIdentity("host_rate_test");
    const { machineToken } = await (
      await fetch(`${relay.origin}/relay/machines/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TEST_RELAY_KEY}`,
        },
        body: JSON.stringify({
          machineId: host.identity.hostId,
          name: "Box",
          platform: "linux",
          publicKey: host.identity.publicKey,
          fingerprint: host.identity.fingerprint,
        }),
      })
    ).json();

    // Failed Bearer attempts on /relay/auth/status count toward the limiter.
    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(`${relay.origin}/relay/auth/status`, {
        headers: { authorization: "Bearer wrong-key" },
      });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ authenticated: false });
    }

    expect(
      (
        await fetch(`${relay.origin}/relay/auth/status`, {
          headers: { authorization: `Bearer ${TEST_RELAY_KEY}` },
        })
      ).status,
    ).toBe(429);

    expect(
      (
        await fetch(`${relay.origin}/relay/auth/unlock`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ key: TEST_RELAY_KEY }),
        })
      ).status,
    ).toBe(429);

    expect(
      await wsUpgradeStatus(`${relay.wsOrigin}/relay/ws/events`, {
        authorization: `Bearer ${TEST_RELAY_KEY}`,
      }),
    ).toBe(429);

    // Host machine tokens stay unaffected so hosts can always reconnect.
    expect(
      await wsUpgradeStatus(`${relay.wsOrigin}/relay/ws/host`, {
        authorization: `Bearer ${machineToken}`,
      }),
    ).toBe(101);
  });

  it("invalidates existing browser sessions when DREAM_RELAY_KEY rotates", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-rotate-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const dbPath = path.join(dir, "relay.db");

    const relay1 = await startRelayServer({
      relayKey: TEST_RELAY_KEY,
      port: 0,
      dbPath,
    });
    const unlock = await fetch(`${relay1.origin}/relay/auth/unlock`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ key: TEST_RELAY_KEY }),
    });
    const cookieHeader = unlock.headers.get("set-cookie").split(";")[0];
    expect(
      (
        await fetch(`${relay1.origin}/relay/machines`, {
          headers: { cookie: cookieHeader },
        })
      ).status,
    ).toBe(200);
    await relay1.close();

    // Restart with a rotated DREAM_RELAY_KEY: old browser session is rejected.
    const relay2 = await bootRelay({ relayKey: ROTATED_RELAY_KEY, dbPath });
    expect(
      (
        await fetch(`${relay2.origin}/relay/machines`, {
          headers: { cookie: cookieHeader },
        })
      ).status,
    ).toBe(401);
  });

  it("bridges E2EE HTTP and WebSocket traffic and disconnects a deleted host without affecting the master key", async () => {
    const relay = await bootRelay();
    const host = await makeIdentity("host_workstation");

    const { machineToken } = await (
      await fetch(`${relay.origin}/relay/machines/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${TEST_RELAY_KEY}`,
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
      headers: { authorization: `Bearer ${TEST_RELAY_KEY}` },
    });
    presenceWs.on("message", (raw) =>
      presenceEvents.push(JSON.parse(String(raw))),
    );
    await new Promise((r) => presenceWs.once("open", r));

    // Host connects outbound using its per-machine token.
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

    await new Promise((r) => setTimeout(r, 30));
    expect(
      presenceEvents.some(
        (e) =>
          e.t === "machine_status" &&
          e.machineId === host.identity.hostId &&
          e.online === true,
      ),
    ).toBe(true);

    // Client connects through relay with Bearer relay key and speaks E2EE.
    const clientWs = new WebSocket(
      `${relay.wsOrigin}/relay/ws/client/${encodeURIComponent(host.identity.hostId)}`,
      { headers: { authorization: `Bearer ${TEST_RELAY_KEY}` } },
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

    // Deleting the machine kicks its host socket and revokes its machineToken.
    const hostClosed = new Promise((resolve) =>
      hostWs.once("close", (code) => resolve(code)),
    );
    const delRes = await fetch(
      `${relay.origin}/relay/machines/${encodeURIComponent(host.identity.hostId)}`,
      {
        method: "DELETE",
        headers: { authorization: `Bearer ${TEST_RELAY_KEY}` },
      },
    );
    expect(delRes.status).toBe(200);
    expect(await hostClosed).toBe(4401);

    // Old machineToken can no longer reconnect.
    expect(
      await wsUpgradeStatus(`${relay.wsOrigin}/relay/ws/host`, {
        authorization: `Bearer ${machineToken}`,
      }),
    ).toBe(401);

    clientWs.close();
    presenceWs.close();
  });

  it("backs up and migrates a single-user legacy relay.db, and refuses multi-user merges by default", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-migrate-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const dbPath = path.join(dir, "relay.db");

    const createLegacyDb = (targetPath, multiUser) => {
      const legacy = new DatabaseSync(targetPath);
      legacy.exec(`
        PRAGMA foreign_keys = ON;
        CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, password_hash TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE device_codes (device_code_hash TEXT PRIMARY KEY, user_code TEXT NOT NULL UNIQUE, label TEXT NOT NULL, user_id TEXT REFERENCES users(id) ON DELETE CASCADE, approved_token TEXT, expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
        CREATE TABLE machines (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
          platform TEXT NOT NULL, public_key TEXT NOT NULL, fingerprint TEXT NOT NULL,
          version TEXT, token_hash TEXT NOT NULL UNIQUE, last_seen_at TEXT NOT NULL, created_at TEXT NOT NULL
        );
        INSERT INTO users VALUES ('u1', 'a@b.com', 'A', 'hash', '2026-01-01T00:00:00Z');
        INSERT INTO machines VALUES ('m1', 'u1', 'Box', 'linux', 'pk', 'fp', '0.39.0', 'th1', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      `);
      if (multiUser) {
        legacy.exec(`
          INSERT INTO users VALUES ('u2', 'b@b.com', 'B', 'hash', '2026-01-01T00:00:00Z');
          INSERT INTO machines VALUES ('m2', 'u2', 'Other', 'darwin', 'pk2', 'fp2', '0.39.0', 'th2', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
        `);
      }
      legacy.close();
    };

    // Single-user legacy DB backs up and migrates cleanly.
    createLegacyDb(dbPath, false);
    const relay = await bootRelay({ dbPath });
    expect(
      readdirSync(dir).some((name) => name.startsWith("relay.db.bak-")),
    ).toBe(true);
    const res = await fetch(`${relay.origin}/relay/machines`, {
      headers: { authorization: `Bearer ${TEST_RELAY_KEY}` },
    });
    expect(res.status).toBe(200);
    const { machines } = await res.json();
    expect(machines).toHaveLength(1);
    expect(machines[0].id).toBe("m1");

    // Multi-user legacy DB refuses silent merge unless allowLegacyMerge is set.
    const multiPath = path.join(dir, "multi.db");
    createLegacyDb(multiPath, true);
    await expect(
      startRelayServer({
        relayKey: TEST_RELAY_KEY,
        port: 0,
        dbPath: multiPath,
      }),
    ).rejects.toThrow(/Refusing to migrate multi-user/);
  });
});
