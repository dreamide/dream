// Upgrades a throwaway app with build/installer.nsh while its processes are
// still running, as they are when Dream updates. Uses electron-builder's real
// NSIS templates and installs under a temporary folder with its own app ID, so
// an installed Dream is untouched. Windows only.
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Arch, build, Platform } from "electron-builder";

if (process.platform !== "win32") {
  throw new Error("The installer test must run on Windows.");
}

const NAME = "DreamInstallerTest";
const PACKAGE = "dream-installer-test";
const include = fileURLToPath(
  new URL("../build/installer.nsh", import.meta.url),
);
const root = mkdtempSync(path.join(tmpdir(), "dream-installer-"));
const installed = path.join(root, "installed");
const marker = path.join(installed, "resources", "version.txt");
const pidLog = path.join(root, "pids.txt");

// Stands in for the window and the Host. SQLite opens its file without delete
// sharing, as Electron does app.asar, so the file cannot be moved or replaced
// while this runs.
const PROCESS_SOURCE = `
const { appendFileSync } = require("node:fs");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const [pidLog, respawn] = process.argv.slice(2);
globalThis.held = new DatabaseSync(path.join(__dirname, "held.db"));
globalThis.held.exec("PRAGMA user_version");
appendFileSync(pidLog, process.pid + "\\n");
const keepAlive = () =>
  spawn(respawn, [__filename, pidLog], { detached: true, stdio: "ignore" })
    .on("exit", keepAlive);
if (respawn) keepAlive();
setInterval(() => {}, 1000);
`;

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const loggedPids = () =>
  existsSync(pidLog)
    ? readFileSync(pidLog, "utf8").trim().split("\n").map(Number)
    : [];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function buildInstaller(version) {
  const project = path.join(root, `project-${version}`);
  const app = path.join(project, "app");
  const resources = path.join(app, "resources");
  mkdirSync(resources, { recursive: true });
  copyFileSync(process.execPath, path.join(app, `${NAME}.exe`));
  copyFileSync(process.execPath, path.join(app, "dream-host.exe"));
  writeFileSync(path.join(resources, "run.cjs"), PROCESS_SOURCE);
  writeFileSync(path.join(resources, "held.db"), "");
  writeFileSync(path.join(resources, "version.txt"), version);
  writeFileSync(
    path.join(project, "package.json"),
    JSON.stringify({ name: PACKAGE, version, main: "x.js" }),
  );
  await build({
    projectDir: project,
    prepackaged: app,
    publish: "never",
    targets: Platform.WINDOWS.createTarget("nsis", Arch.x64),
    config: {
      appId: "ai.dreamdream.installer-test",
      productName: NAME,
      compression: "store",
      electronVersion: "40.0.0",
      directories: { output: path.join(project, "out") },
      win: { signAndEditExecutable: false },
      nsis: {
        artifactName: "dream-test.exe",
        createDesktopShortcut: false,
        createStartMenuShortcut: false,
        differentialPackage: false,
        include,
      },
    },
  });
  return path.join(project, "out", "dream-test.exe");
}

const run = (file, args, env = process.env) => {
  const started = Date.now();
  const { status, error } = spawnSync(file, args, { env, timeout: 120_000 });
  if (error) throw error;
  return { status, seconds: ((Date.now() - started) / 1000).toFixed(1) };
};

async function start(executables, { respawn = false } = {}) {
  rmSync(pidLog, { force: true });
  for (const name of executables) {
    spawn(
      path.join(installed, name),
      [
        path.join(installed, "resources", "run.cjs"),
        pidLog,
        ...(respawn ? [path.join(installed, "dream-host.exe")] : []),
      ],
      { cwd: root, detached: true, stdio: "ignore" },
    ).unref();
  }
  const expected = executables.length * (respawn ? 2 : 1);
  for (let i = 0; i < 100 && loggedPids().length < expected; i += 1) {
    await sleep(100);
  }
  if (loggedPids().length < expected) throw new Error("The app did not start.");
}

const window = `${NAME}.exe`;
const host = "dream-host.exe";
// What PowerShell 7 leaves in the environment of a Dream started from it.
const brokenPowerShell = {
  ...process.env,
  PSModulePath: "C:\\Program Files\\PowerShell\\7\\Modules",
};
const scenarios = [
  { name: "update, Host still running", run: [host], args: ["--updated"] },
  { name: "update, window and Host", run: [window, host], args: ["--updated"] },
  { name: "installer run by hand, Host in background", run: [host], args: [] },
  {
    name: "PowerShell unusable",
    run: [host],
    args: ["--updated"],
    env: brokenPowerShell,
  },
  {
    name: "processes that restart each other",
    run: [window],
    respawn: true,
    args: ["--updated"],
  },
];

let failed = false;
try {
  const [first, second] = await Promise.all(
    ["1.0.0", "2.0.0"].map(buildInstaller),
  );
  // `/D` must come last, unquoted.
  const clean = run(first, ["/S", `/D=${installed}`]);
  if (clean.status !== 0 || readFileSync(marker, "utf8") !== "1.0.0") {
    throw new Error(`The first install failed (${clean.status}).`);
  }
  // Each scenario installs over the one before, switching between the two.
  let current = "1.0.0";
  for (const scenario of scenarios) {
    const target = current === "1.0.0" ? "2.0.0" : "1.0.0";
    await start(scenario.run, scenario);
    const upgrade = run(
      target === "2.0.0" ? second : first,
      ["/S", ...scenario.args],
      scenario.env,
    );
    const version = existsSync(marker) ? readFileSync(marker, "utf8") : "none";
    const left = loggedPids().filter(isAlive);
    const passed =
      upgrade.status === 0 && version === target && left.length === 0;
    failed ||= !passed;
    current = version;
    console.log(
      `${passed ? "PASS" : "FAIL"} ${scenario.name}: exit ${upgrade.status}, version ${version}, ${left.length} left running, ${upgrade.seconds}s`,
    );
    for (const pid of left) process.kill(pid);
    if (left.length) await sleep(500);
  }
} finally {
  const uninstaller = path.join(installed, `Uninstall ${NAME}.exe`);
  if (existsSync(uninstaller)) {
    run(uninstaller, ["/S", `_?=${installed}`]);
  }
  rmSync(root, { force: true, maxRetries: 5, recursive: true });
  // Where the installer keeps a copy of itself for later updates.
  rmSync(path.join(process.env.LOCALAPPDATA, `${PACKAGE}-updater`), {
    force: true,
    recursive: true,
  });
}
process.exitCode = failed ? 1 : 0;
