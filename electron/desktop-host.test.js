// The desktop's home host end to end: real detached hosts on a temporary
// desktop data directory, attached through the edge listener.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {
  API_SESSION_TOKEN_HEADER,
  childHostHome,
  ensureDaemon,
  findRunningHost,
  getRunDirectory,
  HOST_VERSION,
  hostIdentityFileFor,
  hostOptionFlags,
  loadHostIdentity,
  probeDaemon,
  runDaemonCli,
  setStartsWithDream,
  stopRunningDaemon,
  verifyPinnedLocalHost,
} from "@dream/host";
import {
  acquireStateLock,
  isStateLockHeld,
  readStateLockRecord,
  stateLockPaths,
} from "@dream/host/storage";
import { HOST_PROTOCOL_VERSION } from "@dream/protocol/host-protocol.js";
import { afterAll, afterEach, expect, test, vi } from "vitest";
import {
  createHomeHostAttachment,
  withInProcessFallback,
} from "./desktop-host.js";

const dataDirectory = mkdtempSync(path.join(os.tmpdir(), "dream-home-host-"));
const stateDatabasePath = path.join(dataDirectory, "dream.db");
// The user's own `dream-host` home, kept out of the real ~/.dream/host.
const userHome = mkdtempSync(path.join(os.tmpdir(), "dream-user-host-"));
const env = { ...process.env, DREAM_DB_PATH: "", DREAM_HOST_HOME: userHome };
const desktopRun = getRunDirectory(
  childHostHome(stateDatabasePath),
  HOST_PROTOCOL_VERSION,
);
const userRun = getRunDirectory(userHome, HOST_PROTOCOL_VERSION);
const version = HOST_VERSION;

const attach = ({ appVersion = version, replaceDesktopHost = false } = {}) =>
  createHomeHostAttachment({
    dataDirectory,
    env,
    log: () => {},
    replaceDesktopHost,
    stateDatabasePath,
    version: appVersion,
  });

const hostInfo = async (port) => {
  const response = await fetch(`http://127.0.0.1:${port}/api/host-info`, {
    headers: { [API_SESSION_TOKEN_HEADER]: "edge-token" },
  });
  expect(response.ok).toBe(true);
  return response.json();
};

const listen = async (edge) =>
  hostInfo(await edge.listen({ apiToken: "edge-token", port: 0 }));

/** Who started the host on the desktop's data, and where it runs. */
const running = () => findRunningHost(stateDatabasePath, { env });

afterEach(async () => {
  await stopRunningDaemon(desktopRun);
  await stopRunningDaemon(userRun);
});

afterAll(() => {
  rmSync(dataDirectory, { force: true, recursive: true });
  rmSync(userHome, { force: true, recursive: true });
});

test("the desktop starts its own host when none runs, and stops it", {
  timeout: 120_000,
}, async () => {
  const edge = attach();
  const info = await listen(edge);
  expect(info.pid).not.toBe(process.pid);
  expect(await running()).toMatchObject({
    owner: "desktop",
    runDirectory: desktopRun,
  });
  expect(readStateLockRecord(stateDatabasePath)).toMatchObject({
    kind: "desktop",
    owner: "desktop",
    pid: info.pid,
    runDirectory: desktopRun,
  });

  // The edge's own credential guards it; the host's never leaves it.
  const refused = await fetch(
    `http://127.0.0.1:${(await probeDaemon(desktopRun)).port}/api/host-info`,
  );
  expect(refused.status).toBe(401);

  await edge.close();
  expect(await probeDaemon(desktopRun)).toBeNull();
  expect(isStateLockHeld(stateDatabasePath)).toBe(false);
});

test("a host the user started is attached to and left running", {
  timeout: 120_000,
}, async () => {
  const { record } = await ensureDaemon({
    env,
    flags: hostOptionFlags({
      dataDir: dataDirectory,
      database: stateDatabasePath,
      idleTimeout: 0,
    }),
    home: userHome,
  });
  const edge = attach({ appVersion: "999.0.0", replaceDesktopHost: true });
  const info = await listen(edge);
  // Its version is not this app's, and replaceDesktopHost is set, yet a
  // user-started host is attached to and left running all the same.
  expect(info.pid).toBe(record.pid);
  expect(await running()).toMatchObject({
    owner: "user",
    runDirectory: userRun,
  });

  await edge.close();
  expect((await probeDaemon(userRun))?.pid).toBe(record.pid);
});

test("a second attachment discovers the terminal after the first desktop closes", {
  timeout: 120000,
}, async () => {
  await ensureDaemon({
    env,
    flags: hostOptionFlags({
      dataDir: dataDirectory,
      database: stateDatabasePath,
      idleTimeout: 0,
    }),
    home: userHome,
  });
  const post = async (port, route, body) =>
    fetch(`http://127.0.0.1:${port}/api/${route}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        [API_SESSION_TOKEN_HEADER]: "edge-token",
      },
      body: JSON.stringify(body),
    }).then((r) => r.json());
  const first = attach();
  const port = await first.listen({ apiToken: "edge-token", port: 0 });
  const sessionId = "survivor";
  try {
    expect(
      await post(port, "terminal-start", { sessionId, cwd: dataDirectory }),
    ).toMatchObject({ status: "running" });
  } finally {
    await first.close();
  }
  const second = attach();
  const next = await second.listen({ apiToken: "edge-token", port: 0 });
  try {
    const { ticket } = await post(next, "host-socket-ticket", {});
    const socket = new WebSocket(
      `ws://127.0.0.1:${next}/api/host-socket?ticket=${ticket}`,
    );
    try {
      const messages = [];
      socket.onmessage = (e) => messages.push(JSON.parse(e.data));
      await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
      });
      socket.send(JSON.stringify({ channel: "terminal", type: "discover" }));
      await vi.waitFor(
        () =>
          expect(messages).toContainEqual(
            expect.objectContaining({
              channel: "terminal",
              sessionId,
              status: "running",
            }),
          ),
        { timeout: 5000 },
      );
    } finally {
      socket.close();
    }
  } finally {
    await second.close();
  }
});

test("a desktop's host left running is reused, or replaced for another version or in development", {
  timeout: 120_000,
}, async () => {
  // A desktop that crashed: its host still runs, owned by a desktop.
  const first = attach();
  const firstPid = (await listen(first)).pid;

  const again = attach();
  expect((await listen(again)).pid).toBe(firstPid);
  expect(await running()).toMatchObject({
    owner: "desktop",
    runDirectory: desktopRun,
  });

  // In development, the version does not change between edits, so a
  // leftover desktop host is replaced on attach.
  const devRestart = attach({ replaceDesktopHost: true });
  const devPid = (await listen(devRestart)).pid;
  expect(devPid).not.toBe(firstPid);

  const upgraded = attach({ appVersion: "999.0.0" });
  expect((await listen(upgraded)).pid).not.toBe(devPid);
  await upgraded.close();
  expect(await probeDaemon(desktopRun)).toBeNull();
});

test("a host from before the lock named its run directory is still found", async () => {
  // A v0.31 host: a PID-only lock record, its run record in the default home.
  writeFileSync(
    stateLockPaths(stateDatabasePath).record,
    JSON.stringify({ kind: "daemon", pid: process.pid, startedAt: "then" }),
  );
  try {
    const probe = async (runDirectory) =>
      runDirectory === userRun ? { pid: process.pid, version: "0.31.0" } : null;
    expect(await findRunningHost(stateDatabasePath, { env, probe })).toEqual({
      owner: "user",
      record: { pid: process.pid, version: "0.31.0" },
      runDirectory: userRun,
    });
  } finally {
    rmSync(stateLockPaths(stateDatabasePath).record, { force: true });
  }
});

test("data held by a host that cannot be reached is refused with a reason", async () => {
  const release = acquireStateLock(stateDatabasePath, { kind: "desktop" });
  try {
    expect(await findRunningHost(stateDatabasePath, { env })).toMatchObject({
      unreachable: true,
    });
    await expect(
      attach().listen({ apiToken: "edge-token", port: 0 }),
    ).rejects.toThrow(/cannot be reached from here/);
  } finally {
    release();
  }
});

test("a host that cannot start falls back to a host in this process", async () => {
  const failing = {
    close: async () => {},
    listen: async () => {
      throw new Error("no host");
    },
    processSessions: { hasActiveSessions: () => false },
  };
  const inProcess = {
    close: async () => {},
    listen: async () => 4321,
    processSessions: { hasActiveSessions: () => true },
    startRemoteAccess: async () => ({ enabled: false }),
  };
  const logged = [];
  const host = withInProcessFallback({
    attached: failing,
    createInProcess: () => inProcess,
    fallBack: true,
    isHeld: () => false,
    log: (message) => logged.push(message),
    stateDatabasePath,
  });
  expect(host.mode).toBe("detached");
  expect(await host.listen({ apiToken: "t", port: 0 })).toBe(4321);
  expect(host.mode).toBe("in-process");
  expect(host.processSessions.hasActiveSessions()).toBe(true);
  expect(logged).toHaveLength(1);

  // With the data held by another host: no fallback.
  const strict = withInProcessFallback({
    attached: failing,
    createInProcess: () => inProcess,
    fallBack: true,
    isHeld: () => true,
    log: () => {},
    stateDatabasePath,
  });
  await expect(strict.listen({ apiToken: "t", port: 0 })).rejects.toThrow(
    "no host",
  );
  expect(strict.mode).toBe("detached");
});

test("a leftover desktop host on an older protocol is found and replaced", {
  timeout: 120_000,
}, async () => {
  const olderProtocol = HOST_PROTOCOL_VERSION - 1;
  const olderRun = getRunDirectory(
    childHostHome(stateDatabasePath),
    olderProtocol,
  );
  mkdirSync(olderRun, { recursive: true });
  const token = "older-protocol-token";
  // Run the older-protocol host in a child process so stopRunningDaemon
  // exercises its real shutdown request and process-exit wait.
  const script = `
    import { writeFileSync } from "node:fs";
    import http from "node:http";
    import path from "node:path";
    import { acquireStateLock } from "@dream/host/storage";
    import { hostIdentityFileFor,loadHostIdentity } from "@dream/host";
    const [dbPath, runDir, token, protocolStr, appVersion] = process.argv.slice(1);
    const protocol = Number(protocolStr);
    const release = acquireStateLock(dbPath, {
      kind: "desktop",
      details: { owner: "desktop", runDirectory: runDir },
    });
    const server = http.createServer((req, res) => {
      if (req.headers["x-dream-api-token"] !== token) {
        res.writeHead(401);
        res.end();
        return;
      }
      if (req.method === "GET" && req.url === "/api/host-info") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          ...loadHostIdentity(hostIdentityFileFor(dbPath)),
          hostProtocolVersion: protocol,
          pid: process.pid,
          version: appVersion,
        }));
        return;
      }
      if (req.method === "POST" && req.url === "/api/host/shutdown") {
        res.writeHead(200);
        res.end();
        server.close(() => {
          release();
          process.exit(0);
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      writeFileSync(
        path.join(runDir, "host.json"),
        JSON.stringify({
          hostProtocolVersion: protocol,
          owner: "desktop",
          pid: process.pid,
          port,
          token,
          version: appVersion,
        }),
      );
      process.stdout.write("ready\\n");
    });
  `;
  const child = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      script,
      stateDatabasePath,
      olderRun,
      token,
      String(olderProtocol),
      version,
    ],
    { cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"] },
  );
  const exited = new Promise((resolve) => child.once("exit", resolve));
  try {
    await new Promise((resolve, reject) => {
      let err = "";
      child.stderr.on("data", (chunk) => {
        err += chunk.toString();
      });
      child.stdout.on("data", (chunk) => {
        if (chunk.toString().includes("ready")) resolve();
      });
      child.once("exit", (code) =>
        reject(new Error(`older host exited early (${code}): ${err}`)),
      );
    });

    // Default probeDaemon still requires the current protocol; protocolVersion: null finds it.
    expect(await probeDaemon(olderRun)).toBeNull();
    expect((await probeDaemon(olderRun, { protocolVersion: null }))?.pid).toBe(
      child.pid,
    );
    expect(await running()).toMatchObject({
      owner: "desktop",
      record: { hostProtocolVersion: olderProtocol, pid: child.pid },
      runDirectory: olderRun,
    });

    let offered = false;
    const independent = createHomeHostAttachment({
      dataDirectory,
      stateDatabasePath,
      version,
      env,
      independent: true,
      onUpgradeRequired: () => {
        offered = true;
      },
    });
    await expect(listen(independent)).rejects.toThrow(/Host Manager/);
    expect(offered).toBe(true);
    const inspected = await verifyPinnedLocalHost({
      stateDatabasePath,
      runDirectory: olderRun,
      managementOnly: true,
    });
    expect(inspected.problem).toMatch(/older than/);
    expect(inspected.endpoint).toBeUndefined();
    expect(inspected.record.pid).toBe(child.pid);
    await independent.close();
    // Even with matching appVersion and replaceDesktopHost: false, a desktop
    // host on an older protocol is stopped and replaced.
    const edge = attach({ appVersion: version, replaceDesktopHost: false });
    const info = await listen(edge);
    expect(info.pid).not.toBe(child.pid);
    expect(info.hostProtocolVersion).toBe(HOST_PROTOCOL_VERSION);
    expect(await exited).toBe(0);

    await edge.close();
  } finally {
    if (child.exitCode === null) child.kill();
    rmSync(olderRun, { force: true, recursive: true });
  }
});

test.each([
  HOST_PROTOCOL_VERSION,
  HOST_PROTOCOL_VERSION - 1,
])("a user-managed Host on protocol %i stays running", async (olderProtocol) => {
  const olderUserRun = getRunDirectory(userHome, olderProtocol);
  mkdirSync(olderUserRun, { recursive: true });
  const identity = loadHostIdentity(hostIdentityFileFor(stateDatabasePath));
  const token = "user-older-protocol-token";
  const server = http.createServer((req, res) => {
    if (req.headers[API_SESSION_TOKEN_HEADER] !== token) {
      res.writeHead(401);
      res.end();
      return;
    }
    if (req.method === "GET" && req.url === "/api/host-info") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          capabilities: ["terminal-discovery"],
          fingerprint: identity.fingerprint,
          hostId: identity.hostId,
          hostProtocolVersion: olderProtocol,
          pid: process.pid,
          publicKey: identity.publicKey,
          version: "0.38.0",
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const release = acquireStateLock(stateDatabasePath, {
    details: { owner: "user", runDirectory: olderUserRun },
    kind: "daemon",
  });
  writeFileSync(
    path.join(olderUserRun, "host.json"),
    JSON.stringify({
      fingerprint: identity.fingerprint,
      hostId: identity.hostId,
      hostProtocolVersion: olderProtocol,
      owner: "user",
      pid: process.pid,
      port,
      token,
      version: "0.38.0",
    }),
  );
  try {
    const edge = attach({ appVersion: "999.0.0", replaceDesktopHost: true });
    if (olderProtocol === HOST_PROTOCOL_VERSION) {
      const info = await listen(edge);
      expect(info.pid).toBe(process.pid);
      expect(info.hostProtocolVersion).toBe(olderProtocol);
    } else {
      await expect(listen(edge)).rejects.toThrow(
        /older than this app supports.*Update dream-host/,
      );
      const write = vi.fn();
      expect(
        await runDaemonCli(["pair", "--home", userHome], {
          env,
          stderr: { write },
        }),
      ).toBe(1);
      expect(write).toHaveBeenCalledWith(
        expect.stringMatching(/protocol .*dream-host stop/),
      );
    }
    await edge.close();
    expect(
      (await probeDaemon(olderUserRun, { protocolVersion: null }))?.pid,
    ).toBe(process.pid);
  } finally {
    release();
    await new Promise((resolve) => server.close(resolve));
    rmSync(olderUserRun, { force: true, recursive: true });
  }
});

// Two host processes start here, which can pass the default 5s on Windows CI.
test("a custom database in the same data directory gets its own host identity", {
  timeout: 30_000,
}, async () => {
  const devDatabasePath = path.join(dataDirectory, "dev.db");
  const devRun = getRunDirectory(
    childHostHome(devDatabasePath),
    HOST_PROTOCOL_VERSION,
  );
  const defaultEdge = attach();
  const devEdge = createHomeHostAttachment({
    dataDirectory,
    env: { ...env, DREAM_DB_PATH: devDatabasePath },
    log: () => {},
    replaceDesktopHost: false,
    stateDatabasePath: devDatabasePath,
    version,
  });
  try {
    const defaultInfo = await listen(defaultEdge);
    const devInfo = await listen(devEdge);
    expect(devInfo.hostId).not.toBe(defaultInfo.hostId);
    expect(devInfo.fingerprint).not.toBe(defaultInfo.fingerprint);
    expect(devInfo.hostId).toBe(
      loadHostIdentity(hostIdentityFileFor(devDatabasePath)).hostId,
    );
  } finally {
    await devEdge.close();
    await defaultEdge.close();
    await stopRunningDaemon(devRun);
  }
});

test("independent manual-start stays offline until an external daemon starts, then attaches and leaves it running", {
  timeout: 120_000,
}, async () => {
  setStartsWithDream(stateDatabasePath, false);
  const edge = createHomeHostAttachment({
    dataDirectory,
    env,
    independent: true,
    log: () => {},
    stateDatabasePath,
    version,
  });
  try {
    const port = await edge.listen({ apiToken: "edge-token", port: 0 });
    const offline = await fetch(`http://127.0.0.1:${port}/api/host-info`, {
      headers: { [API_SESSION_TOKEN_HEADER]: "edge-token" },
    });
    expect(offline.status).toBe(503);
    expect(offline.headers.get("X-Dream-Host-Offline")).toBe("1");

    // User later starts `dream-host serve` in the default host home (not childHostHome).
    const { record } = await ensureDaemon({
      env,
      flags: hostOptionFlags({
        dataDir: dataDirectory,
        database: stateDatabasePath,
        owner: "user",
      }),
      home: userHome,
    });

    const info = await hostInfo(port);
    expect(info.pid).toBe(record.pid);

    await edge.close();
    expect((await probeDaemon(userRun))?.pid).toBe(record.pid);
  } finally {
    setStartsWithDream(stateDatabasePath, true);
    await edge.close().catch(() => {});
  }
});
