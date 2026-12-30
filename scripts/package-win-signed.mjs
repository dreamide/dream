import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { config } from "dotenv";
import { Arch, build, Platform } from "electron-builder";

if (process.platform !== "win32") {
  throw new Error("package:win:signed must be run on Windows.");
}

if (!process.env.CI) {
  config({ path: [".env.local", ".env"], quiet: true });
}
for (const name of [
  "AZURE_SIGNING_ENDPOINT",
  "AZURE_SIGNING_ACCOUNT_NAME",
  "AZURE_SIGNING_CERTIFICATE_PROFILE_NAME",
]) {
  if (!process.env[name]?.trim()) {
    throw new Error(`Missing ${name}. See docs/windows-signing.md.`);
  }
}

// Keep intermediate executables outside the release globs and project watchers.
const output = await mkdtemp(path.join(tmpdir(), "dream-sign-"));
const installer = "Dream-windows-x64.exe";
// Only sign Dream binaries. Preserve signatures on third-party executables.
const pending = new Set([
  path.join("win-unpacked", "Dream.exe"),
  path.join("win-unpacked", "dream-host.exe"),
  installer.replace(/\.exe$/, ".__uninstaller.exe"),
  installer,
]);

// Sign during packaging so NSIS embeds the signed executables and the updater
// blockmap and SHA-512 describe the final, timestamped installer.
function sign({ path: file }) {
  const relative = path.relative(output, file);
  if (!pending.has(relative)) {
    return;
  }
  execFileSync(
    "pwsh",
    [
      "-NoProfile",
      "-NonInteractive",
      "-File",
      "scripts/sign-windows.ps1",
      file,
    ],
    { stdio: "inherit" },
  );
  pending.delete(relative);
}

try {
  await build({
    targets: Platform.WINDOWS.createTarget("nsis", Arch.x64),
    publish: "never",
    config: {
      directories: { output },
      forceCodeSigning: true,
      win: { signtoolOptions: { sign, signingHashAlgorithms: ["sha256"] } },
    },
  });

  if (pending.size) {
    throw new Error(
      `Missing verified signatures for ${[...pending].join(", ")}`,
    );
  }
  await mkdir("release", { recursive: true });
  for (const file of [installer, `${installer}.blockmap`, "latest.yml"]) {
    await copyFile(path.join(output, file), path.join("release", file));
  }
} finally {
  await rm(output, { recursive: true, force: true, maxRetries: 3 });
}
