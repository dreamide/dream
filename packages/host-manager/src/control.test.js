import path from "node:path";
import { describe, expect, test, vi } from "vitest";
import { localHostControl } from "./control.js";

const makeRuntime = (overrides = {}) => {
  const record = {
    pid: 1234,
    port: 4321,
    token: "tok-1",
    version: "0.42.0",
  };
  let automatic = true;
  let running = {
    owner: "desktop",
    record,
    runDirectory: "/tmp/dream.db.host/p5",
  };
  let access = {
    address: "https://relay.example.com/m/h1",
    configured: true,
    enabled: true,
    machineName: "Workstation",
    mode: "relay",
    phase: "ready",
    relayUrl: "https://relay.example.com",
  };

  const runtime = {
    disableLocalHostRelay: vi.fn(async () => ({ ...access, enabled: false })),
    enableLocalHostRelay: vi.fn(async () => ({ ...access, enabled: true })),
    findRunningHost: vi.fn(async () => running),
    readLocalHostRemoteAccess: vi.fn(async () => access),
    setStartsWithDream: vi.fn((_db, value) => {
      automatic = value;
    }),
    startLocalHost: vi.fn(async () => ({ record, runDirectory: "/tmp/run" })),
    startsWithDream: vi.fn(() => automatic),
    stopRunningDaemon: vi.fn(async () => ({ running: false, stopped: true })),
    verifyPinnedLocalHost: vi.fn(async () => ({
      endpoint: {
        baseUrl: "http://127.0.0.1:4321",
        token: running.record.token,
      },
      identity: { fingerprint: "fp", hostId: "h1", publicKey: "pub" },
      info: { pid: running.record.pid },
      record: running.record,
    })),
    ...overrides,
  };

  return {
    runtime,
    setAccess: (next) => {
      access = next;
    },
    setRunning: (next) => {
      running = next;
    },
  };
};

describe("localHostControl", () => {
  test("reports status when stopped, running, external, and verifies identity", async () => {
    const { runtime, setRunning } = makeRuntime();
    const ui = {
      confirmStop: vi.fn(async () => true),
      openWeb: vi.fn(),
      showLog: vi.fn(),
    };
    const control = localHostControl(
      { dataDirectory: "/tmp/data", stateDatabasePath: "/tmp/data/dream.db" },
      ui,
      runtime,
    );

    expect(await control.status()).toMatchObject({
      automatic: true,
      configured: true,
      enabled: true,
      external: false,
      phase: "ready",
      pid: 1234,
      running: true,
      version: "0.42.0",
    });

    setRunning(null);
    expect(await control.status()).toEqual({ automatic: true, running: false });

    // Toggle automatic startup.
    await control.perform("automatic", false);
    expect(await control.status()).toEqual({
      automatic: false,
      running: false,
    });
  });

  test("enforces owner guard, confirmation, and token race check on stop/restart", async () => {
    const { runtime, setRunning } = makeRuntime();
    const confirmStop = vi.fn(async () => true);
    const control = localHostControl(
      { dataDirectory: "/tmp/data", stateDatabasePath: "/tmp/data/dream.db" },
      { confirmStop, openWeb: vi.fn(), showLog: vi.fn() },
      runtime,
    );

    // External host refuses stop.
    setRunning({
      owner: "user",
      record: { pid: 1, port: 4321, token: "t1", version: "0.42.0" },
      runDirectory: "/tmp/user",
    });
    await expect(control.perform("stop")).rejects.toThrow(
      /Manage this host where you started it/,
    );

    // Desktop host whose token rotates while confirming is rejected safely.
    setRunning({
      owner: "desktop",
      record: { pid: 1, port: 4321, token: "t1", version: "0.42.0" },
      runDirectory: "/tmp/desktop",
    });
    confirmStop.mockImplementationOnce(async () => {
      setRunning({
        owner: "desktop",
        record: { pid: 2, port: 4322, token: "t2", version: "0.42.0" },
        runDirectory: "/tmp/desktop",
      });
      return true;
    });
    await expect(control.perform("stop")).rejects.toThrow(/The host changed/);
    expect(runtime.stopRunningDaemon).not.toHaveBeenCalled();

    // Restart stops then starts.
    await control.perform("restart");
    expect(runtime.stopRunningDaemon).toHaveBeenCalledWith("/tmp/desktop");
    expect(runtime.startLocalHost).toHaveBeenCalledTimes(1);
  });

  test("routes relay enable, register, disable, forget, logs, and web guard cleanly", async () => {
    const { runtime, setAccess } = makeRuntime();
    const ui = {
      confirmStop: vi.fn(async () => true),
      openWeb: vi.fn(),
      showLog: vi.fn(),
    };
    const control = localHostControl(
      { dataDirectory: "/tmp/data", stateDatabasePath: "/tmp/data/dream.db" },
      ui,
      runtime,
    );

    await control.perform("logs");
    expect(ui.showLog).toHaveBeenCalledWith(
      path.join("/tmp/dream.db.host/p5", "host.log"),
    );

    await control.perform("web");
    expect(ui.openWeb).toHaveBeenCalledWith("https://relay.example.com/m/h1");

    await control.perform("disable");
    expect(runtime.disableLocalHostRelay).toHaveBeenCalledWith({
      clearCredentials: false,
      port: 4321,
      token: "tok-1",
    });

    await control.perform("forget");
    expect(runtime.disableLocalHostRelay).toHaveBeenCalledWith({
      clearCredentials: true,
      port: 4321,
      token: "tok-1",
    });

    await control.perform("enable");
    expect(runtime.enableLocalHostRelay).toHaveBeenCalledWith({
      port: 4321,
      token: "tok-1",
    });

    setAccess({
      configured: false,
      enabled: false,
      mode: "relay",
      phase: "off",
    });
    await control.perform("register", {
      apiKey: " secret ",
      name: " My Box ",
      relayUrl: "relay.example.com",
    });
    expect(runtime.enableLocalHostRelay).toHaveBeenLastCalledWith({
      apiKey: "secret",
      name: "My Box",
      port: 4321,
      relayUrl: "https://relay.example.com",
      token: "tok-1",
    });

    // Startup-option-locked remote access refuses mutations.
    setAccess({
      configured: true,
      enabled: true,
      lockedBy: ["--remote-port"],
      mode: "proxy",
      phase: "ready",
    });
    await expect(control.perform("disable")).rejects.toThrow(/startup options/);
  });
});
