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

  const runtime = {
    findRunningHost: vi.fn(async () => running),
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
      showLog: vi.fn(),
    };
    const control = localHostControl(
      { dataDirectory: "/tmp/data", stateDatabasePath: "/tmp/data/dream.db" },
      ui,
      runtime,
    );

    expect(await control.status()).toMatchObject({
      automatic: true,
      external: false,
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
      { confirmStop, showLog: vi.fn() },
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
    expect(runtime.stopRunningDaemon).toHaveBeenCalledWith("/tmp/desktop", {
      expectedToken: "t2",
    });
    expect(runtime.startLocalHost).toHaveBeenCalledTimes(1);
  });

  test("opens the local log and rejects retired controls", async () => {
    const { runtime } = makeRuntime();
    const showLog = vi.fn();
    const control = localHostControl(
      { stateDatabasePath: "/tmp/db" },
      { showLog },
      runtime,
    );
    await control.perform("logs");
    expect(showLog).toHaveBeenCalledWith(
      path.join("/tmp/dream.db.host/p5", "host.log"),
    );
    for (const action of ["register", "enable", "web"])
      await expect(control.perform(action)).rejects.toThrow(/unavailable/);
  });
});
