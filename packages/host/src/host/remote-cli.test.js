import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startRelayServer } from "../../../relay/src/server.js";
import { runDaemonCli } from "./daemon.js";
import { createHost } from "./index.js";
import { runRemoteCommand } from "./remote-cli.js";

const TEST_RELAY_KEY = "test-personal-relay-key-0123456789abcdef";

describe("headless dream-host remote CLI", () => {
  const cleanups = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("registers non-interactively via DREAM_RELAY_URL + DREAM_RELAY_KEY, disconnects, and reconnects using saved token", async () => {
    const relay = await startRelayServer({
      port: 0,
      host: "127.0.0.1",
      dbPath: ":memory:",
      relayKey: TEST_RELAY_KEY,
    });
    cleanups.push(() => relay.close());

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

    // Missing relay URL fails cleanly with exit 2 (never falls back to a public URL).
    const missingUrl = await run(["on"], { env: {} });
    expect(missingUrl.code).toBe(2);
    expect(missingUrl.lines.join("\n")).toContain("DREAM_RELAY_URL");
    expect(missingUrl.lines.join("\n")).not.toContain("app.dreamide.dev");

    // Missing key fails cleanly with exit 2.
    const missingKey = await run(["on"], {
      env: { DREAM_RELAY_URL: relay.origin },
    });
    expect(missingKey.code).toBe(2);
    expect(missingKey.lines.join("\n")).toContain("DREAM_RELAY_KEY");

    // Non-loopback plain HTTP is refused before sending the API key.
    const insecure = await run(["on"], {
      env: {
        DREAM_RELAY_URL: "http://relay.example.com",
        DREAM_RELAY_KEY: TEST_RELAY_KEY,
      },
    });
    expect(insecure.code).toBe(2);
    expect(insecure.lines.join("\n")).toContain("https://");

    // Wrong API key returns exit 1 with an actionable 401 message.
    const wrongKey = await run(["on"], {
      env: {
        DREAM_RELAY_URL: relay.origin,
        DREAM_RELAY_KEY: "wrong-relay-key-that-fails-auth-123456",
      },
    });
    expect(wrongKey.code).toBe(1);
    expect(wrongKey.lines.join("\n")).toContain("401");

    // Valid env vars register and connect non-interactively.
    const enabled = await run(["on"], {
      values: { name: "box-1" },
      env: {
        DREAM_RELAY_URL: relay.origin,
        DREAM_RELAY_KEY: TEST_RELAY_KEY,
      },
    });
    expect(enabled.code).toBe(0);
    expect(enabled.lines.join("\n")).toContain(`connected to ${relay.origin}`);
    expect(enabled.lines.join("\n")).toContain("Open on web:");

    // Turning off disconnects cleanly.
    const disabled = await run(["off"]);
    expect(disabled.code).toBe(0);
    expect(disabled.lines.join("\n")).toContain("Remote access is off.");

    // Subsequent `remote on` reconnects using the saved machineToken with no env/flags.
    const reconnected = await run(["on"], { env: {} });
    expect(reconnected.code).toBe(0);
    expect(reconnected.lines.join("\n")).toContain(
      `connected to ${relay.origin}`,
    );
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
    expect(errText).toContain("dream-host remote on --relay <url> --key <key>");
  });
});
