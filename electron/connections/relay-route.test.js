import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHost } from "@dream/host";
import { afterEach, describe, expect, it } from "vitest";
import { startRelayServer } from "../../packages/relay/src/server.js";
import { createDesktopHostConnections } from "./desktop-connections.js";
import { createRelayAccount } from "./relay-account.js";
import { createRelayRoutes } from "./relay-route.js";

const cleanups = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()();
  }
});

describe("Desktop relay-route through route-supervisor", () => {
  it("authenticates, registers a machine, dials a relay route E2EE, and reads its catalog", async () => {
    const relay = await startRelayServer({ port: 0, dbPath: ":memory:" });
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

    // Desktop Relay Account signs up and registers the host.
    const account = createRelayAccount({
      file: path.join(tempDir, "account.json"),
    });
    const signedIn = await account.login({
      relayUrl: relay.origin,
      email: "desktop@example.com",
      password: "password123",
      mode: "register",
      name: "Desktop User",
    });
    expect(signedIn.signedIn).toBe(true);

    const registered = await account.registerMachine({
      machineId: desc.hostId,
      name: "Remote Box",
      platform: process.platform,
      publicKey: desc.publicKey,
      fingerprint: desc.fingerprint,
      version: desc.version,
    });

    await fetch(`http://127.0.0.1:${localPort}/api/remote/access/enable`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-dream-api-token": "tok",
      },
      body: JSON.stringify({
        mode: "relay",
        relayUrl: relay.origin,
        machineToken: registered.machineToken,
        machineName: "Remote Box",
        userEmail: "desktop@example.com",
      }),
    });

    // Desktop connects via route-supervisor over the `relay` route!
    const connections = createDesktopHostConnections({
      relayRoutes: createRelayRoutes({
        getCredentials: () => account.getCredentials(),
      }),
    });
    cleanups.push(() => connections.disconnectAll());

    const endpoint = await connections.connect({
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
    });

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
  });
});
