import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHost, enableLocalHostRelay } from "@dream/host";
import { afterEach, describe, expect, it } from "vitest";
import { startRelayServer } from "../../packages/relay/src/server.js";
import { createDesktopHostConnections } from "./desktop-connections.js";
import { createRelayConfig } from "./relay-config.js";
import { createRelayRoutes } from "./relay-route.js";

const TEST_RELAY_KEY = "drk_test_desktop_relay_route_key_0123456789";

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => "kwallet",
  encryptString: (text) => Buffer.from(`enc:${text}`, "utf8"),
  decryptString: (buf) => buf.toString("utf8").replace(/^enc:/, ""),
};

const cleanups = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()();
  }
});

describe("Desktop relay-route through route-supervisor", () => {
  it("connects with a relay API key, registers a machine, dials E2EE, and reads its catalog", async () => {
    const relay = await startRelayServer({
      relayKey: TEST_RELAY_KEY,
      port: 0,
      dbPath: ":memory:",
    });
    cleanups.push(() => relay.close());

    const tempDir = mkdtempSync(path.join(os.tmpdir(), "dream-desktop-relay-"));
    cleanups.push(() => rmSync(tempDir, { recursive: true, force: true }));

    // Boot remote host and enable outbound relay.
    const hostDir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-host2-"));
    cleanups.push(() => rmSync(hostDir, { recursive: true, force: true }));
    const host = createHost({ dataDirectory: hostDir, version: "0.39.0" });
    cleanups.push(() => host.close());
    const localPort = await host.listen({ apiToken: "tok", port: 0 });
    const desc = host.getHostDescriptor();

    // Desktop Relay Config validates URL + API key and registers the host.
    const config = createRelayConfig({
      onRelayChanged: () => connections.retireRelayRoutes(),
      file: path.join(tempDir, "relay-config.json"),
      safeStorage: fakeSafeStorage,
    });
    // Desktop connects via route-supervisor over the `relay` route.
    const connections = createDesktopHostConnections({
      relayRoutes: createRelayRoutes({
        getCredentials: () => config.getCredentials(),
      }),
    });
    cleanups.push(() => connections.disconnectAll());
    const connected = await config.connect({
      relayUrl: relay.origin,
      apiKey: TEST_RELAY_KEY,
    });
    expect(connected).toEqual({ configured: true, relayUrl: relay.origin });

    await enableLocalHostRelay({
      apiKey: TEST_RELAY_KEY,
      name: "Remote Box",
      port: localPort,
      relayUrl: relay.origin,
      token: "tok",
    });

    const request = {
      hostId: desc.hostId,
      routes: [
        {
          id: `relay:${desc.hostId}`,
          kind: "relay",
          relayUrl: relay.origin,
          machineId: desc.hostId,
          publicKey: desc.publicKey,
          fingerprint: desc.fingerprint,
        },
      ],
      expectedIdentity: {
        hostId: desc.hostId,
        fingerprint: desc.fingerprint,
      },
    };
    const endpoint = await connections.connect(request);

    expect(endpoint.hostId).toBe(desc.hostId);
    expect(endpoint.fingerprint).toBe(desc.fingerprint);

    const catalogRes = await endpoint.fetch("http://relay.local/api/catalog", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(catalogRes.status).toBe(200);
    const catalog = await catalogRes.json();
    expect(catalog.host.hostId).toBe(desc.hostId);

    config.disconnect();
    expect(connections.getEndpoint(desc.hostId)).toBeNull();
    await expect(connections.connect(request)).rejects.toThrow(
      /Connect to your Dream Relay/,
    );
    await config.connect({ relayUrl: relay.origin, apiKey: TEST_RELAY_KEY });
    const fresh = await connections.connect(request);
    expect(fresh).not.toBe(endpoint);
    expect(fresh.hostId).toBe(desc.hostId);

    const second = await startRelayServer({
      relayKey: TEST_RELAY_KEY,
      port: 0,
      dbPath: ":memory:",
    });
    cleanups.push(() => second.close());
    await config.connect({ relayUrl: second.origin, apiKey: TEST_RELAY_KEY });
    expect(connections.getEndpoint(desc.hostId)).toBeNull();
    await expect(connections.connect(request)).rejects.toThrow(
      /different relay server/i,
    );
  });

  it("refuses missing credentials, invalid URLs, origin mismatches, and 401 API keys", async () => {
    const baseOpts = {
      signal: new AbortController().signal,
      expectedIdentity: null,
      onLost: () => {},
    };

    const unconfigured = createRelayRoutes({ getCredentials: () => null });
    await expect(
      unconfigured.open(
        {
          id: "relay:m1",
          kind: "relay",
          relayUrl: "https://my-relay.example.com",
          machineId: "m1",
        },
        baseOpts,
      ),
    ).rejects.toThrow(/Connect to your Dream Relay/);

    const routes = createRelayRoutes({
      getCredentials: () => ({
        relayUrl: "https://my-relay.example.com",
        apiKey: TEST_RELAY_KEY,
      }),
    });

    await expect(
      routes.open(
        {
          id: "relay:m1",
          kind: "relay",
          relayUrl: "not-a-url",
          machineId: "m1",
        },
        baseOpts,
      ),
    ).rejects.toThrow(/Invalid Dream Relay URL/);

    await expect(
      routes.open(
        {
          id: "relay:m1",
          kind: "relay",
          relayUrl: "https://other-relay.example.com",
          machineId: "m1",
        },
        baseOpts,
      ),
    ).rejects.toThrow(/different relay server/);

    // Real 401 from relay maps to a fatal unauthorized refusal.
    const relay = await startRelayServer({
      relayKey: TEST_RELAY_KEY,
      port: 0,
      dbPath: ":memory:",
    });
    cleanups.push(() => relay.close());

    const wrongKeyRoutes = createRelayRoutes({
      getCredentials: () => ({
        relayUrl: relay.origin,
        apiKey: "wrong-key-that-fails-401",
      }),
    });
    await expect(
      wrongKeyRoutes.open(
        {
          id: "relay:m1",
          kind: "relay",
          relayUrl: relay.origin,
          machineId: "m1",
        },
        baseOpts,
      ),
    ).rejects.toThrow(/rejected your API key/i);
  });
});
