// The manager must never initialize the IDE, acquire its workspace lock,
// or start a host merely because someone wants to inspect it.
import "./load-env.js";
import { fileURLToPath } from "node:url";
import { app, dialog } from "electron";
import { resolveDesktopAppPaths } from "./app-paths.js";

if (process.argv.includes("--host-manager")) {
  try {
    const { runHostManager } = await import("@dream/local-host-manager");
    const rootDir = fileURLToPath(new URL("../", import.meta.url));
    await runHostManager(resolveDesktopAppPaths({ app, rootDir }));
  } catch (error) {
    dialog.showErrorBox("Could not open Dream Host Manager", error.message);
    app.exit(1);
  }
} else {
  await import("./main.js");
}
