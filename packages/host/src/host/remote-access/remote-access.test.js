import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { readRemoteAccess } from "@dream/protocol/remote-access-view.js";
import { afterEach, expect, test } from "vitest";
import {
  createProxyRemoteAccess,
  createRemoteAccess,
} from "./remote-access.js";

const cleanups = [];
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

const OVERRIDE = {
  origins: ["https://dream.example.com"],
  port: 6000,
  sources: { remoteOrigins: "--remote-origin", remotePort: "--remote-port" },
  trustForwardedHost: true,
};

const portInUse = async () => {
  throw Object.assign(new Error("listen EADDRINUSE"), { code: "EADDRINUSE" });
};

const withOverride = ({
  override = OVERRIDE,
  listen,
  fetchImpl = async () => Response.json({ hostId: "host" }),
} = {}) => {
  const dataDirectory = mkdtempSync(path.join(os.tmpdir(), "dream-remote-"));
  cleanups.push(() => rmSync(dataDirectory, { force: true, recursive: true }));
  const settingsFile = path.join(dataDirectory, "remote-access.json");
  const calls = [];
  const access = createRemoteAccess({
    override,
    proxy: {
      close: async () => {
        calls.push("close");
      },
      dataDirectory,
      fetchImpl,
      hostId: () => "host",
      listen:
        listen ??
        (async (options) => {
          calls.push(["listen", options]);
          return { origins: options.publicOrigins, port: options.port };
        }),
      settingsFile,
    },
  });
  return { access, calls, settingsFile };
};

test("remote access set at start serves its port, reports where it came from, and refuses runtime mutations", async () => {
  const { access, calls } = withOverride();
  const status = await access.start();
  expect(status).toMatchObject({
    address: "https://dream.example.com",
    enabled: true,
    listening: true,
    lockedBy: ["--remote-origin", "--remote-port"],
    mode: "proxy",
    origin: "https://dream.example.com",
    override: { sources: { remotePort: "--remote-port" } },
    phase: "ready",
    port: 6000,
    ready: true,
  });
  expect(calls).toEqual([
    [
      "listen",
      {
        port: 6000,
        publicOrigins: ["https://dream.example.com"],
        trustForwardedHost: true,
      },
    ],
  ]);

  const refusedEnable = await access.enable({ mode: "relay" });
  expect(refusedEnable.problem).toMatchObject({
    code: "overridden",
    refused: true,
  });
  expect(refusedEnable.problem.message).toContain("--remote-port");
  expect(refusedEnable).toMatchObject({
    lockedBy: ["--remote-origin", "--remote-port"],
    phase: "ready",
  });

  const refusedDisable = await access.disable();
  expect(refusedDisable).toMatchObject({
    listening: true,
    phase: "ready",
    problem: { code: "overridden", refused: true },
  });

  const refusedLogout = await access.logout();
  expect(refusedLogout).toMatchObject({
    listening: true,
    phase: "ready",
    problem: { code: "overridden", refused: true },
  });

  await access.close();
  expect(calls.at(-1)).toBe("close");
});

test("startup removes the retired cloudflared connector directory when present", async () => {
  const { access, settingsFile } = withOverride();
  const retired = `${settingsFile}.cloudflare`;
  mkdirSync(path.join(retired, "runtime"), { recursive: true });
  writeFileSync(path.join(retired, "tunnel-token"), "eyJ-secret");
  await access.start();
  expect(existsSync(retired)).toBe(false);
});

test("start-up options report unreachable, wrong host, unnamed origin, and busy port problems", async () => {
  const unreachable = await withOverride({
    fetchImpl: async () => new Response("", { status: 502 }),
  }).access.start();
  expect(unreachable).toMatchObject({
    address: "https://dream.example.com",
    lockedBy: ["--remote-origin", "--remote-port"],
    mode: "proxy",
    phase: "notReady",
    problem: { code: "unreachable", params: { port: 6000 } },
  });
  expect(unreachable.problem.message).toContain(
    "reverse proxy forwards https://dream.example.com to http://127.0.0.1:6000",
  );

  const wrongHost = await withOverride({
    fetchImpl: async () => Response.json({ hostId: "another" }),
  }).access.start();
  expect(wrongHost).toMatchObject({
    origin: null,
    phase: "notReady",
    problem: { code: "unreachable" },
  });
  expect(wrongHost.problem.message).toContain("reaches a different Dream host");

  const unnamed = await withOverride({
    fetchImpl: async () => {
      throw new Error("Nothing should be checked.");
    },
    override: {
      ...OVERRIDE,
      origins: [],
      sources: { remotePort: "--remote-port" },
    },
  }).access.start();
  expect(unnamed).toMatchObject({
    address: null,
    listening: true,
    lockedBy: ["--remote-port"],
    phase: "notReady",
    problem: null,
  });

  const busy = await withOverride({ listen: portInUse }).access.start();
  expect(busy).toMatchObject({
    listening: false,
    lockedBy: ["--remote-origin", "--remote-port"],
    phase: "notReady",
    problem: { code: "port-in-use", params: { port: 6000 } },
  });
});

test("createRemoteAccess validates missing options for the chosen mode", () => {
  expect(() => createRemoteAccess({ override: OVERRIDE })).toThrow(/proxy/i);
  expect(() => createRemoteAccess({})).toThrow(/relay/i);
  expect(typeof createProxyRemoteAccess).toBe("function");
});

test("a status from a host older than its phase is read the same way", () => {
  const older = {
    checkedAt: null,
    enabled: true,
    httpsPort: 443,
    listening: true,
    mode: "cloudflare",
    origin: null,
    port: 5410,
    problem: null,
    ready: false,
    requestedOrigin: "https://dream.example.com",
  };
  expect(readRemoteAccess(older)).toEqual({
    address: "https://dream.example.com",
    configured: true,
    lockedBy: null,
    phase: "checking",
  });
  expect(
    readRemoteAccess({ ...older, origin: older.requestedOrigin, ready: true }),
  ).toMatchObject({ address: "https://dream.example.com", phase: "ready" });
  const unreachable = { code: "unreachable", message: "", url: null };
  expect(readRemoteAccess({ ...older, problem: unreachable }).phase).toBe(
    "notReady",
  );
  expect(
    readRemoteAccess({ ...older, problem: { ...unreachable, refused: true } })
      .phase,
  ).toBe("checking");
  expect(
    readRemoteAccess({
      ...older,
      configured: false,
      enabled: false,
      mode: "tailscale",
      requestedOrigin: null,
    }),
  ).toEqual({ address: null, configured: false, lockedBy: null, phase: "off" });
  expect(readRemoteAccess({ ...older, enabled: false }).configured).toBe(false);
  expect(
    readRemoteAccess({
      ...older,
      mode: "proxy",
      override: { sources: { remotePort: "DREAM_HOST_REMOTE_PORT" } },
    }).lockedBy,
  ).toEqual(["DREAM_HOST_REMOTE_PORT"]);
  expect(readRemoteAccess({ ...older, mode: "proxy" }).lockedBy).toEqual([
    "--remote-port",
  ]);
  expect(
    readRemoteAccess({
      ...older,
      address: null,
      lockedBy: ["--remote-port"],
      phase: "notReady",
    }),
  ).toEqual({
    address: null,
    configured: true,
    lockedBy: ["--remote-port"],
    phase: "notReady",
  });
});
