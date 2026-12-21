import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startRelayServer } from "../../../relay/src/server.js";
import { createHost } from "./index.js";
import { createRelayRemoteAccess } from "./relay-client.js";
import {
  disableLocalHostRelay,
  enableLocalHostRelay,
  readLocalHostRemoteAccess,
  registerHostWithRelay,
} from "./relay-control.js";

const TEST_RELAY_KEY = "drk_test_relay_control_secret_0123456789abcd";

describe("local host relay control & credential lifecycle", () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("enables via shared orchestration, preserves token on disable, and clears token on clearCredentials", async () => {
    const relay = await startRelayServer({
      port: 0,
      host: "127.0.0.1",
      dbPath: ":memory:",
      relayKey: TEST_RELAY_KEY,
    });
    cleanups.push(() => relay.close());

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-ctrl-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const host = createHost({
      dataDirectory: tmpDir,
      version: "0.0.0-test",
    });
    cleanups.push(() => host.close());
    const port = await host.listen({ apiToken: "local-secret", port: 0 });
    const relayFile = path.join(tmpDir, "relay-access.json");

    const enabled = await enableLocalHostRelay({
      apiKey: TEST_RELAY_KEY,
      name: "Workstation",
      port,
      relayUrl: relay.origin,
      token: "local-secret",
    });

    expect(enabled.phase).toBe("ready");
    expect(enabled.configured).toBe(true);
    expect(enabled.machineName).toBe("Workstation");

    // Plain disable keeps the saved machineToken for quick re-enable.
    const disabled = await disableLocalHostRelay({
      port,
      token: "local-secret",
    });
    expect(disabled.phase).toBe("off");
    expect(disabled.configured).toBe(true);
    expect(
      JSON.parse(readFileSync(relayFile, "utf8")).machineToken,
    ).toBeTruthy();

    // Reconnecting without relayUrl/apiKey reuses the saved machineToken.
    const reconnected = await enableLocalHostRelay({
      port,
      token: "local-secret",
    });
    expect(reconnected.phase).toBe("ready");
    expect(
      (await readLocalHostRemoteAccess({ port, token: "local-secret" })).phase,
    ).toBe("ready");

    // Disconnecting with clearCredentials wipes machineToken on disk via logout().
    const loggedOut = await disableLocalHostRelay({
      port,
      token: "local-secret",
      clearCredentials: true,
    });
    expect(loggedOut.phase).toBe("off");
    expect(loggedOut.configured).toBe(false);
    expect(JSON.parse(readFileSync(relayFile, "utf8")).machineToken).toBeNull();
  });

  it("refuses redirects and returns neutral 401/403 wording when registering", async () => {
    let seenInit = null;
    await expect(
      registerHostWithRelay({
        apiKey: "bad-key",
        fetchImpl: async (_url, init) => {
          seenInit = init;
          return new Response("Unauthorized", { status: 401 });
        },
        hostInfo: {
          fingerprint: "fp",
          hostId: "h1",
          publicKey: "pub",
        },
        machineName: "Box",
        relayUrl: "https://relay.example.com",
      }),
    ).rejects.toThrow(
      "Relay rejected the API key (401). Check your relay API key.",
    );
    expect(seenInit?.redirect).toBe("error");

    await expect(
      registerHostWithRelay({
        apiKey: "key",
        fetchImpl: async () => {
          throw new TypeError("fetch failed", {
            cause: Object.assign(
              new Error("connect ECONNREFUSED 127.0.0.1:443"),
              {
                code: "ECONNREFUSED",
              },
            ),
          });
        },
        hostInfo: {
          fingerprint: "fp",
          hostId: "h1",
          publicKey: "pub",
        },
        machineName: "Box",
        relayUrl: "https://relay.example.com",
      }),
    ).rejects.toThrow(
      "Could not reach relay at https://relay.example.com: connection refused (ECONNREFUSED).",
    );
  });

  it("supersedes queued connects immediately when logout/disable runs and reports invalid relay URLs distinctly", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-serial-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
    const settingsFile = path.join(tmpDir, "relay-access.json");

    const opened = [];
    class HangingSocket extends EventEmitter {
      static CONNECTING = 0;
      readyState = 0;
      constructor(url, opts) {
        super();
        opened.push({ url, opts });
      }
      terminate() {
        this.readyState = 3;
      }
      close() {
        this.readyState = 3;
      }
    }

    const client = createRelayRemoteAccess({
      settingsFile,
      identity: {
        hostId: "host-1",
        publicKey: "pub",
        fingerprint: "fp",
      },
      privateKeyPem: "pem",
      getDescriptor: () => ({
        hostId: "host-1",
        fingerprint: "fp",
        publicKey: "pub",
        version: "0.0.0",
        hostProtocolVersion: 2,
        capabilities: [],
      }),
      handleHttp: async () => new Response("ok"),
      handleSocket: () => ({ receive: () => {}, close: () => {} }),
      WebSocketImpl: /** @type {any} */ (HangingSocket),
    });

    // Non-loopback http:// is refused as invalid-relay-url, not needs-login.
    const invalid = await client.enable({
      relayUrl: "http://relay.example.com",
      machineToken: "tok",
    });
    expect(invalid.problem).toMatchObject({
      code: "invalid-relay-url",
      refused: true,
    });

    // Queue an enable (opens HangingSocket) + a second enable + an immediate logout.
    // The second enable must be superseded and never open a second socket, and
    // logout must settle immediately with phase: "off" and machineToken: null.
    const first = client.enable({
      relayUrl: "https://relay.example.com",
      machineToken: "tok-1",
    });
    const second = client.enable({
      relayUrl: "https://relay.example.com",
      machineToken: "tok-2",
    });
    const off = await client.logout();
    await Promise.all([first, second]);

    expect(off.phase).toBe("off");
    expect(off.configured).toBe(false);
    expect(opened.length).toBeLessThanOrEqual(1);
    if (opened[0]) {
      expect(opened[0].opts.handshakeTimeout).toBe(15_000);
    }
    expect(
      JSON.parse(readFileSync(settingsFile, "utf8")).machineToken,
    ).toBeNull();
  });
});
