import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRelayClientSession } from "@dream/protocol/relay-mux.js";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { startRelayServer } from "../../../relay/src/server.js";
import { createHost } from "./index.js";

const cleanups = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()();
  }
});

describe("host outbound E2EE relay client", () => {
  it("connects outbound to @dream/relay and serves E2EE catalog & host-socket requests", async () => {
    const relay = await startRelayServer({ port: 0, dbPath: ":memory:" });
    cleanups.push(() => relay.close());

    const tempDir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-host-"));
    cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));

    const host = createHost({
      dataDirectory: tempDir,
      version: "0.39.0",
    });
    cleanups.push(() => host.close());

    const localPort = await host.listen({ apiToken: "local-secret", port: 0 });
    const descriptor = host.getHostDescriptor();

    // Sign up user and register this machine with the relay.
    const { token } = await (
      await fetch(`${relay.origin}/relay/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "owner@example.com",
          password: "password123",
        }),
      })
    ).json();

    const { machineToken } = await (
      await fetch(`${relay.origin}/relay/machines/register`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          machineId: descriptor.hostId,
          name: "Dev Workstation",
          platform: process.platform,
          publicKey: descriptor.publicKey,
          fingerprint: descriptor.fingerprint,
          version: descriptor.version,
        }),
      })
    ).json();

    // Turn on relay remote access through the host's local API.
    const enableRes = await fetch(
      `http://127.0.0.1:${localPort}/api/remote/access/enable`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-dream-api-token": "local-secret",
        },
        body: JSON.stringify({
          mode: "relay",
          relayUrl: relay.origin,
          machineToken,
          machineName: "Dev Workstation",
          userEmail: "owner@example.com",
        }),
      },
    );
    expect(enableRes.status).toBe(200);
    const status = await enableRes.json();
    expect(status.mode).toBe("relay");
    expect(status.phase).toBe("ready");
    expect(status.ready).toBe(true);
    expect(status.webUrl).toBe(
      `${relay.origin}/m/${encodeURIComponent(descriptor.hostId)}`,
    );

    // Connect a remote client over the relay using E2EE.
    const clientWs = new WebSocket(
      `${relay.wsOrigin}/relay/ws/client/${encodeURIComponent(descriptor.hostId)}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    cleanups.push(async () => {
      clientWs.close();
    });
    await new Promise((resolve) => clientWs.once("open", resolve));

    const clientSession = createRelayClientSession({
      machineId: descriptor.hostId,
      expectedIdentity: {
        hostId: descriptor.hostId,
        publicKey: descriptor.publicKey,
        fingerprint: descriptor.fingerprint,
      },
      sendFrame: (frame) => clientWs.send(JSON.stringify(frame)),
    });
    clientWs.on("message", (raw) =>
      clientSession.receiveFrame(JSON.parse(String(raw))),
    );

    const verified = await clientSession.ready;
    expect(verified.hostId).toBe(descriptor.hostId);

    // Call /api/catalog end-to-end encrypted through the relay into Hono!
    const catalogRes = await clientSession.fetch("/api/catalog", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(catalogRes.status).toBe(200);
    const catalog = await catalogRes.json();
    expect(catalog.host.hostId).toBe(descriptor.hostId);
    expect(Array.isArray(catalog.projects)).toBe(true);

    // Open tunneled host-socket and subscribe to catalog events!
    const hostSock = clientSession.openSocket("/api/host-socket");
    await new Promise((resolve) => {
      hostSock.onopen = resolve;
    });
    expect(hostSock.readyState).toBe(1);

    // Turning remote access off disconnects the relay immediately.
    const disableRes = await fetch(
      `http://127.0.0.1:${localPort}/api/remote/access/disable`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-dream-api-token": "local-secret",
        },
        body: "{}",
      },
    );
    const disabled = await disableRes.json();
    expect(disabled.phase).toBe("off");
    expect(disabled.enabled).toBe(false);
    expect(relay.hub.isMachineOnline(descriptor.hostId)).toBe(false);
  });
});
