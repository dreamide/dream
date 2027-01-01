import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runDaemonCli } from "./daemon.js";
import { createHost } from "./index.js";
import { runRemoteCommand } from "./remote-cli.js";

describe("headless dream-host remote CLI", () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("stays local and rejects old sharing commands even with saved credentials", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "dream-remote-cli-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    const host = createHost({
      dataDirectory: tmpDir,
      version: "0.0.0-test",
    });
    cleanups.push(() => host.close());
    const localPort = await host.listen({ apiToken: "local-secret", port: 0 });

    const record = { port: localPort, token: "local-secret" };

    const run = async (args, { values = {}, env = {} } = {}) => {
      const lines = [];
      const written = [];
      const code = await runRemoteCommand({
        name: "remote",
        args,
        env,
        values,
        record,
        print: (line) => lines.push(line),
        write: (value) => written.push(value),
      });
      return { code, lines, written };
    };

    for (const action of ["on", "off"]) {
      const result = await run([action], {
        env: {
          DREAM_RELAY_URL: "https://example.invalid",
          DREAM_RELAY_KEY: "old",
        },
      });
      expect(result.code).toBe(2);
      expect(result.lines.join(" ")).toContain("retired");
    }
    expect(
      (await run(["status"], { values: { json: true } })).written[0],
    ).toMatchObject({ mode: "off", enabled: false });
    expect((await run(["check"])).code).toBe(1);
  });
  it("checks a failed public address again before pairing", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "dream-pair-cli-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));

    // The public origin: down when the host starts, then up, as a tunnel is.
    let hostId = null;
    const tunnel = createServer((_request, response) => {
      response.writeHead(hostId ? 200 : 502, {
        "content-type": "application/json",
      });
      response.end(JSON.stringify({ hostId }));
    });
    await new Promise((resolve) => tunnel.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => tunnel.close(resolve)));
    const origin = `http://127.0.0.1:${tunnel.address().port}`;

    const host = createHost({
      dataDirectory: tmpDir,
      remoteOverride: {
        origins: [origin],
        port: 0,
        sources: { remotePort: "--remote-port" },
        trustForwardedHost: false,
      },
      version: "0.0.0-test",
    });
    cleanups.push(() => host.close());
    const port = await host.listen({ apiToken: "local-secret", port: 0 });
    expect((await host.startRemoteAccess()).phase).toBe("notReady");

    const pair = async () => {
      const lines = [];
      const code = await runRemoteCommand({
        name: "pair",
        args: [],
        values: {},
        record: { port, token: "local-secret" },
        print: (line) => lines.push(line),
        write: () => {},
      });
      expect(code).toBe(0);
      expect(lines[0]).toMatch(/^Pairing code: /);
      return lines.join("\n");
    };

    const failed = await pair();
    expect(failed).toContain(`${origin} answered 502`);
    expect(failed).not.toContain("--remote-origin");

    hostId = host.getHostDescriptor().hostId;
    expect(await pair()).toContain(`this host's address, ${origin},`);
  });
  it("names the remote flags when pairing with remote access off", async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "dream-pair-cli-"));
    cleanups.push(() => rmSync(tmpDir, { recursive: true, force: true }));
    const host = createHost({ dataDirectory: tmpDir, version: "0.0.0-test" });
    cleanups.push(() => host.close());
    const port = await host.listen({ apiToken: "local-secret", port: 0 });
    const lines = [];
    await runRemoteCommand({
      name: "pair",
      args: [],
      values: {},
      record: { port, token: "local-secret" },
      print: (line) => lines.push(line),
      write: () => {},
    });
    expect(lines.join("\n")).toContain("Remote access is off");
    expect(lines.join("\n")).toContain("--remote-port and --remote-origin");
  });
  it("does not strand a daemon when an older environment only sets the port", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "dream-upgrade-"));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const env = { DREAM_HOST_HOME: home, DREAM_HOST_REMOTE_PORT: "5401" };
    const sink = { write: () => true };
    for (const [command, code] of [
      ["status", 3],
      ["stop", 3],
      ["help", 0],
      ["ensure", 2],
      ["serve", 2],
    ])
      expect(
        await runDaemonCli([command], { env, stdout: sink, stderr: sink }),
      ).toBe(code);
  });
  it("rejects the removed `dream-host login` command with a migration hint", async () => {
    let errText = "";
    const code = await runDaemonCli(["login"], {
      env: {},
      stdout: { write: () => true },
      stderr: {
        write: (chunk) => {
          errText += String(chunk);
          return true;
        },
      },
    });
    expect(code).toBe(2);
    expect(errText).toContain("--remote-port and --remote-origin");
  });
});
