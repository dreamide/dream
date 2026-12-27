import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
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
      fetchImpl,
      hostId: () => "host",
      listen:
        listen ??
        (async (options) => {
          calls.push(["listen", options]);
          return { origins: options.publicOrigins, port: options.port };
        }),
    },
  });
  return { access, calls, settingsFile };
};

test("remote access set at start serves its port, reports where it came from, and cannot be enabled at runtime", async () => {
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

  await access.close();
  expect(calls.at(-1)).toBe("close");
});

test("startup preserves the retired cloudflared connector directory when present", async () => {
  const { access, settingsFile } = withOverride();
  const retired = `${settingsFile}.cloudflare`;
  mkdirSync(path.join(retired, "runtime"), { recursive: true });
  writeFileSync(path.join(retired, "tunnel-token"), "eyJ-secret");
  await access.start();
  expect(existsSync(retired)).toBe(true);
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

  expect(() =>
    withOverride({ override: { ...OVERRIDE, origins: [] } }),
  ).toThrow(/remote-origin/);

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
  expect(typeof createProxyRemoteAccess).toBe("function");
});

test("saved relay credentials cannot start remote access", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "dream-off-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "relay-access.json");
  writeFileSync(
    file,
    JSON.stringify({
      enabled: true,
      machineToken: "old",
      relayUrl: "https://invalid.example",
    }),
  );
  const access = createRemoteAccess({
    relay: { settingsFile: file },
    proxy: {
      listen: () => {
        throw new Error("unexpected listener");
      },
    },
  });
  for (const status of [
    access.status(),
    await access.start(),
    await access.refresh(),
  ])
    expect(status).toMatchObject({
      phase: "off",
      enabled: false,
      listening: false,
    });
  await access.close();
  expect(existsSync(file)).toBe(true);
});
