import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const CLI_PATH = path.resolve(import.meta.dirname, "cli.js");
const ENV_KEY = "drk_dotenv_loaded_relay_secret_key_0123456789";
const OVERRIDE_KEY = "drk_explicit_env_relay_secret_key_9876543210";

const cleanups = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()();
  }
});

function cleanRelayEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("DREAM_RELAY_")) {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

function startCli({ cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_PATH], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanups.push(async () => {
      if (child.exitCode !== null || child.killed) return;
      child.kill();
      await new Promise((done) => child.once("exit", done));
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Timed out waiting for relay CLI.\nstdout: ${stdout}\nstderr: ${stderr}`,
        ),
      );
    }, 10_000);

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      const match = stdout.match(/Dream Relay listening at (http:\/\/\S+)/);
      if (match) {
        clearTimeout(timer);
        resolve({ origin: match[1], child });
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(
          `Relay CLI exited early with code ${code}.\nstdout: ${stdout}\nstderr: ${stderr}`,
        ),
      );
    });
  });
}

describe("@dream/relay CLI dotenv loading", () => {
  it("loads DREAM_RELAY_KEY from .env in cwd", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-cli-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    writeFileSync(
      path.join(dir, ".env"),
      [
        `DREAM_RELAY_KEY=${ENV_KEY}`,
        "DREAM_RELAY_HOST=127.0.0.1",
        "DREAM_RELAY_PORT=0",
        "DREAM_RELAY_DB=:memory:",
      ].join("\n"),
      "utf8",
    );

    const { origin } = await startCli({ cwd: dir, env: cleanRelayEnv() });
    const res = await fetch(`${origin}/relay/machines`, {
      headers: { authorization: `Bearer ${ENV_KEY}` },
    });
    expect(res.status).toBe(200);
  });

  it("keeps explicit process.env variables over .env values", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "dream-relay-cli-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    writeFileSync(
      path.join(dir, ".env"),
      [
        `DREAM_RELAY_KEY=${ENV_KEY}`,
        "DREAM_RELAY_HOST=127.0.0.1",
        "DREAM_RELAY_PORT=0",
        "DREAM_RELAY_DB=:memory:",
      ].join("\n"),
      "utf8",
    );

    const { origin } = await startCli({
      cwd: dir,
      env: cleanRelayEnv({ DREAM_RELAY_KEY: OVERRIDE_KEY }),
    });

    const withOverride = await fetch(`${origin}/relay/machines`, {
      headers: { authorization: `Bearer ${OVERRIDE_KEY}` },
    });
    expect(withOverride.status).toBe(200);

    const withDotenv = await fetch(`${origin}/relay/machines`, {
      headers: { authorization: `Bearer ${ENV_KEY}` },
    });
    expect(withDotenv.status).toBe(401);
  });
});
