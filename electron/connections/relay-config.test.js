import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startRelayServer } from "../../packages/relay/src/server.js";
import { createRelayConfig, normalizeRelayUrl } from "./relay-config.js";

const TEST_RELAY_KEY = "drk_test_relay_config_secret_key_0123456789";

const makeFakeSafeStorage = ({
  available = true,
  backend = "kwallet",
} = {}) => {
  let isAvailable = available;
  return {
    setAvailable(next) {
      isAvailable = next;
    },
    isEncryptionAvailable: () => isAvailable,
    getSelectedStorageBackend: () => backend,
    encryptString: (text) => Buffer.from(`enc:${text}`, "utf8"),
    decryptString: (buf) => buf.toString("utf8").replace(/^enc:/, ""),
  };
};

const cleanups = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()();
  }
});

describe("createRelayConfig", () => {
  it("normalizes valid origins and rejects non-loopback http, paths, and embedded credentials", () => {
    expect(normalizeRelayUrl("relay.example.com")).toBe(
      "https://relay.example.com",
    );
    expect(normalizeRelayUrl("http://127.0.0.1:4100/")).toBe(
      "http://127.0.0.1:4100",
    );
    expect(normalizeRelayUrl("http://localhost:4100")).toBe(
      "http://localhost:4100",
    );
    expect(() => normalizeRelayUrl("")).toThrow(/relay server URL/i);
    expect(() => normalizeRelayUrl("http://relay.example.com")).toThrow(
      /https:\/\//i,
    );
    expect(() =>
      normalizeRelayUrl("https://relay.example.com/subpath"),
    ).toThrow(/without a path/i);
    expect(() =>
      normalizeRelayUrl("https://user:pass@relay.example.com"),
    ).toThrow(/credentials/i);
  });

  it("requires OS credential store encryption and rejects basic_text backend", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-enc-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "relay-config.json");

    const unavailable = createRelayConfig({
      file,
      safeStorage: makeFakeSafeStorage({ available: false }),
    });
    await expect(
      unavailable.connect({
        relayUrl: "http://127.0.0.1:4100",
        apiKey: TEST_RELAY_KEY,
      }),
    ).rejects.toThrow(/OS credential store/i);

    const basicText = createRelayConfig({
      file,
      safeStorage: makeFakeSafeStorage({
        available: true,
        backend: "basic_text",
      }),
    });
    await expect(
      basicText.connect({
        relayUrl: "http://127.0.0.1:4100",
        apiKey: TEST_RELAY_KEY,
      }),
    ).rejects.toThrow(/OS credential store/i);
  });

  it("validates credentials and relay payload, loads lazily after safeStorage becomes ready, and handles disconnect races", async () => {
    const relay = await startRelayServer({
      relayKey: TEST_RELAY_KEY,
      port: 0,
      dbPath: ":memory:",
    });
    cleanups.push(() => relay.close());

    const dir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-cfg-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "relay-config.json");
    const legacyFile = path.join(dir, "relay-account.json");
    writeFileSync(legacyFile, '{"token":"old"}');

    const safeStorage = makeFakeSafeStorage();
    const config = createRelayConfig({
      file,
      legacyAccountFile: legacyFile,
      safeStorage,
    });
    expect(existsSync(legacyFile)).toBe(false);
    expect(config.getConfig()).toEqual({ configured: false, relayUrl: "" });

    // Non-relay server returning 200 HTML is rejected.
    const nonRelay = createRelayConfig({
      file,
      safeStorage,
      fetchImpl: async () =>
        new Response("<html>not a relay</html>", { status: 200 }),
    });
    await expect(
      nonRelay.connect({ relayUrl: relay.origin, apiKey: TEST_RELAY_KEY }),
    ).rejects.toThrow(/valid Dream Relay response/i);

    // Wrong API key is rejected and nothing is persisted.
    await expect(
      config.connect({ relayUrl: relay.origin, apiKey: "wrong-key" }),
    ).rejects.toThrow(/Invalid/i);
    expect(config.getConfig().configured).toBe(false);

    // Valid URL + API key persists encrypted and never leaks key in getConfig().
    const state = await config.connect({
      relayUrl: relay.origin,
      apiKey: TEST_RELAY_KEY,
    });
    expect(state).toEqual({ configured: true, relayUrl: relay.origin });
    expect("apiKey" in state).toBe(false);

    const onDisk = JSON.parse(readFileSync(file, "utf8"));
    expect(onDisk.encrypted).toBe(true);
    expect(onDisk.apiKey).not.toBe(TEST_RELAY_KEY);

    // Simulate Linux startup: safeStorage starts unavailable, then becomes ready.
    const linuxStorage = makeFakeSafeStorage({ available: false });
    const reloaded = createRelayConfig({ file, safeStorage: linuxStorage });
    expect(reloaded.getConfig().configured).toBe(false);
    linuxStorage.setAvailable(true);
    expect(reloaded.getConfig()).toEqual({
      configured: true,
      relayUrl: relay.origin,
    });
    expect(reloaded.getCredentials()).toEqual({
      relayUrl: relay.origin,
      apiKey: TEST_RELAY_KEY,
    });

    // The same connection can stay up until the stored credential changes.
    let retired = 0;
    const rotating = createRelayConfig({
      file,
      safeStorage,
      fetchImpl: async () => Response.json({ machines: [] }),
      onRelayChanged: () => {
        retired++;
      },
    });
    await rotating.connect({ relayUrl: relay.origin, apiKey: TEST_RELAY_KEY });
    expect(retired).toBe(0);
    await rotating.connect({ relayUrl: relay.origin, apiKey: "replacement" });
    expect(retired).toBe(1);

    // Disconnect during an in-flight connect prevents the stale connect from saving.
    let resolveFetch;
    const racing = createRelayConfig({
      file: path.join(dir, "race.json"),
      safeStorage,
      fetchImpl: () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    });
    const pendingConnect = racing.connect({
      relayUrl: relay.origin,
      apiKey: TEST_RELAY_KEY,
    });
    racing.disconnect();
    resolveFetch(
      new Response(JSON.stringify({ machines: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await pendingConnect;
    expect(racing.getConfig().configured).toBe(false);
  });

  it("ignores legacy unencrypted v1 records on load", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-legacy-cfg-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "relay-config.json");
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        relayUrl: "https://relay.example.com",
        encrypted: false,
        token: "drt_old",
      }),
    );

    const config = createRelayConfig({
      file,
      safeStorage: makeFakeSafeStorage(),
    });
    expect(config.getConfig()).toEqual({ configured: false, relayUrl: "" });
    expect(config.getCredentials()).toBeNull();
  });

  it("explains network, DNS, redirect, and HTTP failures instead of raw 'fetch failed'", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-errors-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, "relay-config.json");
    const safeStorage = makeFakeSafeStorage();

    const withFetch = (fetchImpl) =>
      createRelayConfig({ file, safeStorage, fetchImpl });

    await expect(
      withFetch(async () => {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("getaddrinfo ENOTFOUND relay.test"), {
            code: "ENOTFOUND",
            hostname: "relay.test",
          }),
        });
      }).connect({ relayUrl: "https://relay.test", apiKey: TEST_RELAY_KEY }),
    ).rejects.toThrow(
      "Could not reach https://relay.test: DNS lookup failed for relay.test (ENOTFOUND).",
    );

    await expect(
      withFetch(async () => {
        throw new TypeError("fetch failed", {
          cause: new Error("unexpected redirect"),
        });
      }).connect({ relayUrl: "https://relay.test", apiKey: TEST_RELAY_KEY }),
    ).rejects.toThrow(
      "Could not reach https://relay.test: server returned an unexpected redirect.",
    );

    await expect(
      withFetch(
        async () =>
          new Response("<html>Bad Gateway</html>", {
            status: 502,
            statusText: "Bad Gateway",
          }),
      ).connect({ relayUrl: "https://relay.test", apiKey: TEST_RELAY_KEY }),
    ).rejects.toThrow("Relay at https://relay.test returned 502 Bad Gateway.");
  });
});
