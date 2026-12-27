// The desktop's launch and quit with fake Electron parts, databases and
// hosts: a held workspace ends the launch, a failed workspace move blocks
// the writer, host options are built once, and quit tears down in order.

import { StateLockedError } from "@dream/host/storage";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDesktopLaunch } from "./desktop-launch.js";

const STATE_DB = "/data/dream.db";
const WORKSPACE_DB = "/data/dream.workspace.db";

const createFakes = ({
  env = {},
  isDevelopment = false,
  moveFails = false,
  locked = false,
  external = false,
} = {}) => {
  const steps = [];
  const shown = [];
  const exits = [];
  const created = { attachments: [], hosts: [], queues: [], renderers: [] };
  // A home host (host/home-host.js) recording what the launch calls.
  const fakeHost = (mode) => ({
    mode,
    processSessions: {
      hasActiveSessions: () => false,
      stopAllProcesses: async () => {},
    },
    close: async () => steps.push("host.close"),
    listen: async (options) => steps.push(["host.listen", options]),
    startRemoteAccess: async () => steps.push("host.startRemoteAccess"),
  });
  const connections = {
    disconnectAll: async () => steps.push("connections.disconnectAll"),
    getEndpoint: (hostId) => ({ hostId }),
  };
  const ports = [5001, 5002];
  const launch = createDesktopLaunch({
    appName: "Dream",
    electron: {
      app: { isPackaged: false },
      dialog: { showErrorBox: (title, text) => shown.push({ text, title }) },
    },
    env,
    exit: (code) => exits.push(code),
    getConnections: () => connections,
    hosts: {
      createHomeHostAttachment: (options) => {
        created.attachments.push(options);
        return fakeHost("detached");
      },
      createHost: (options) => {
        created.hosts.push(options);
        return fakeHost("in-process");
      },
      withInProcessFallback: (options) => ({ ...options.attached, options }),
    },
    isDevelopment,
    paths: {
      appDir: "/app/electron",
      clientDirectory: "/app/dist",
      dataDirectory: "/data",
    },
    persistence: {
      desktopProfile: (localPath) => ({
        localPath,
        read: () =>
          external
            ? { kind: "external", origin: "https://host.example" }
            : { kind: "local" },
        workspacePath: () => "/data/external.db",
        save: (choice) => steps.push(["save", choice]),
        installId: (id) => id,
      }),
      isolateWorkspace: () => null,
      acquireStateLock: (databasePath, options) => {
        steps.push(["lock", databasePath, options]);
        if (locked) {
          throw new StateLockedError(`${databasePath}.host-lock`, { pid: 42 });
        }
        return () => steps.push("lock.release");
      },
      closeWorkspaceDatabase: () => steps.push("database.close"),
      configureHostDataDirectory: (directory) =>
        steps.push(["dataDirectory", directory]),
      createWorkspaceSaveQueue: ({ databasePath, withCatalog }) => {
        const queue = {
          databasePath,
          withCatalog,
          flushAndClose: async () => steps.push("queue.flushAndClose"),
          write: async (name, payload) =>
            steps.push(["queue.write", name, payload]),
        };
        created.queues.push(queue);
        return queue;
      },
      importLegacyStateDatabase: (databasePath) => {
        steps.push(["importLegacy", databasePath]);
        return false;
      },
      installIdConfigValue: (installId) => ({ key: "installId", installId }),
      prepareWorkspaceDatabase: ({ stateDatabasePath }) => {
        steps.push(["prepareWorkspace", stateDatabasePath]);
        if (moveFails) throw new Error("disk full");
        return {
          backupPath: null,
          migrated: false,
          workspaceDatabasePath: WORKSPACE_DB,
        };
      },
      readOrCreatePersistedInstallId: ({ databasePath }) => ({
        created: databasePath === WORKSPACE_DB,
        installId: "install-1",
      }),
      resolveStateDatabasePath: () => STATE_DB,
    },
    renderer: {
      createRendererServerManager: (options) => {
        let hostListening = null;
        const server = {
          getUrl: () => "http://127.0.0.1:5002",
          options,
          start: async () => {
            hostListening = options.startApi({
              apiToken: "token",
              port: options.apiServerPort,
            });
            steps.push("renderer.start");
          },
          stop: async () => steps.push("renderer.stop"),
          whenHostListening: () => hostListening,
        };
        created.renderers.push(server);
        return server;
      },
      getPort: async () => ports.shift(),
    },
    version: "1.2.3",
  });
  return { created, exits, launch, shown, steps };
};

describe("createDesktopLaunch", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("ends the launch when another desktop holds the workspace", () => {
    const { created, exits, launch, shown, steps } = createFakes({
      locked: true,
    });

    expect(launch.prepare()).toBeNull();

    expect(steps).toEqual([
      ["dataDirectory", "/data"],
      ["lock", WORKSPACE_DB, { kind: "desktop" }],
    ]);
    expect(shown).toEqual([
      {
        text: expect.stringContaining("(process 42)"),
        title: "Dream is already running",
      },
    ]);
    expect(exits).toEqual([1]);
    expect(created.queues).toEqual([]);
    expect(created.hosts).toEqual([]);
    expect(created.attachments).toEqual([]);
  });

  it("blocks autosave and releases the lock if migration fails", () => {
    const { created, launch, steps } = createFakes({ moveFails: true });
    expect(() => launch.prepare()).toThrow("disk full");
    expect(steps.at(-1)).toBe("lock.release");
    expect(created.queues).toEqual([]);
    expect(created.hosts).toEqual([]);
  });

  it("builds the host options once for the home host and its in-process fallback", () => {
    const { created, launch } = createFakes();

    const prepared = launch.prepare();

    expect(
      created.queues.map(({ databasePath, withCatalog }) => [
        databasePath,
        withCatalog,
      ]),
    ).toEqual([[WORKSPACE_DB, false]]);
    const [attachment] = created.attachments;
    expect(attachment).toEqual({
      clientDirectory: "/app/dist",
      dataDirectory: "/data",
      diagnosticsEnabled: true,
      independent: false,
      replaceDesktopHost: false,
      resolveRemoteHost: expect.any(Function),
      stateDatabasePath: STATE_DB,
      version: "1.2.3",
    });
    expect(attachment.resolveRemoteHost("ssh-1")).toEqual({ hostId: "ssh-1" });
    expect(prepared.host.options).toMatchObject({
      fallBack: true,
      stateDatabasePath: STATE_DB,
    });
    expect(created.hosts).toEqual([]);
    expect(prepared.hostMode()).toBe("detached");

    // The fallback host gets the same options; the workspace moved out, so
    // it keeps a writer of its own.
    prepared.host.options.createInProcess();
    const {
      independent: _independent,
      replaceDesktopHost: _replaceDesktopHost,
      ...shared
    } = attachment;
    expect(created.hosts).toEqual([{ ...shared, kind: "desktop" }]);
    expect(created.hosts[0].resolveRemoteHost).toBe(
      attachment.resolveRemoteHost,
    );
    prepared.host.mode = "in-process";
    expect(prepared.hostMode()).toBe("in-process");
  });

  it("replaces a leftover desktop host in development", () => {
    const { created, launch } = createFakes({ isDevelopment: true });

    launch.prepare();

    expect(created.attachments[0]).toMatchObject({ replaceDesktopHost: true });
  });

  it("starts the renderer server on two ports, then remote access, then saves a new install id", async () => {
    const { created, launch, steps } = createFakes();
    const prepared = launch.prepare();
    steps.length = 0;

    const { hostListening, rendererServer } = await launch.start();
    await hostListening;
    await Promise.resolve();

    expect(launch.rendererServer()).toBe(rendererServer);
    expect(created.renderers[0].options).toMatchObject({
      apiServerPort: 5001,
      appDir: "/app/electron",
      developmentRendererUrl: "http://127.0.0.1:5002",
      internalRendererPort: 5002,
      rendererProbeIntervalMs: 300,
      rendererStartupTimeoutMs: 45000,
    });
    expect(steps).toEqual([
      ["host.listen", { apiToken: "token", port: 5001 }],
      "renderer.start",
      "host.startRemoteAccess",
    ]);

    expect(launch.readInstallId()).toBe("install-1");
    expect(prepared.saveQueue).toBe(created.queues[0]);
  });

  it("quits in order: host, connections, renderer server, save queue, database, lock", async () => {
    const { launch, steps } = createFakes();
    launch.prepare();
    await launch.start();
    steps.length = 0;

    await launch.quit();

    expect(steps).toEqual([
      "host.close",
      "connections.disconnectAll",
      "renderer.stop",
      "queue.flushAndClose",
      "database.close",
      "lock.release",
    ]);
  });

  it("stops the teardown at the first failing step, as before", async () => {
    const { launch, steps } = createFakes();
    const prepared = launch.prepare();
    prepared.host.close = async () => {
      throw new Error("host stuck");
    };

    await expect(launch.quit()).rejects.toThrow("host stuck");

    expect(steps).not.toContain("queue.flushAndClose");
    expect(steps).not.toContain("lock.release");
  });
});

it("External verifies before opening a writer and skips every local Host path", async () => {
  const { launch, created, steps } = createFakes({
    external: true,
    env: { DREAM_HOST_MODE: "in-process" },
  });
  const host = { mode: "detached", close: vi.fn() };
  const prepared = await launch.prepare(async () => {
    expect(created.queues).toEqual([]);
    return { host, identity: { hostId: "h", fingerprint: "a" } };
  });
  expect(prepared.host).toBe(host);
  expect(created.hosts).toEqual([]);
  expect(created.attachments).toEqual([]);
  expect(steps.flat()).not.toContain("importLegacy");
  expect(steps.flat()).not.toContain("prepareWorkspace");
  expect(created.queues[0].databasePath).toBe("/data/external.db");
  await launch.quit({ kind: "local" });
  expect(steps.indexOf("queue.flushAndClose")).toBeLessThan(
    steps.findIndex((step) => step[0] === "save"),
  );
});
