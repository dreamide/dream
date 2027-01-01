import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import electron from "electron";
import { build } from "vite";

const scratch = mkdtempSync(path.join(tmpdir(), "dream-renderer-"));
const page = "scripts/renderer-check/index.html";
let runner;
const interrupt = () => {
  process.exitCode = 1;
  runner?.kill();
};
process.once("SIGINT", interrupt);
process.once("SIGTERM", interrupt);
try {
  await build({
    envFile: false,
    base: "./",
    publicDir: false,
    logLevel: "error",
    build: {
      outDir: scratch,
      emptyOutDir: false,
      rolldownOptions: { input: path.resolve(page) },
    },
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (process.exitCode) throw new Error("Renderer check interrupted");
  runner = spawn(
    electron,
    [
      path.join(import.meta.dirname, "window.cjs"),
      path.join(scratch, page),
      path.join(scratch, "profile"),
    ],
    { env, stdio: "inherit", timeout: 120_000 },
  );
  const [code, signal] = await once(runner, "close");
  if (code !== 0) throw new Error(`Renderer checks failed (${signal ?? code})`);
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
