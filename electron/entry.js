// The manager must never initialize the IDE, acquire its workspace lock,
// or start a host merely because someone wants to inspect it.
import "./load-env.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, dialog } from "electron";

if (process.argv.includes("--host-manager")) {
  try {
    const { runHostManager } = await import("@dream/local-host-manager");
    const root = fileURLToPath(new URL("../", import.meta.url));
    await runHostManager({
      dataDirectory: path.join(app.getPath("appData"), "dreamide"),
      clientDirectory: path.join(root, "dist"),
      icon: path.join(
        app.isPackaged ? process.resourcesPath : path.join(root, "public"),
        process.platform === "win32" ? "icon.ico" : "icon.png",
      ),
    });
  } catch (error) {
    dialog.showErrorBox("Could not open Dream Host Manager", error.message);
    app.exit(1);
  }
} else {
  await import("./main.js");
}
