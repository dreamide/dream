import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  configureHostDataDirectory,
  resolveStateDatabasePath,
} from "@dream/host";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  shell,
  Tray,
} from "electron";
import { localHostControl } from "./control.js";

const title = "Dream Host Manager";
const asset = (file) => fileURLToPath(new URL(file, import.meta.url));

export function runHostManager({ dataDirectory, clientDirectory, icon }) {
  configureHostDataDirectory(dataDirectory);
  const stateDatabasePath = resolveStateDatabasePath();
  // Independent profile and instance lock per host, including development.
  const id = createHash("sha256")
    .update(stateDatabasePath)
    .digest("hex")
    .slice(0, 16);
  const profile = path.join(dataDirectory, "manager", id);
  mkdirSync(profile, { recursive: true });
  app.setName(title);
  app.setPath("userData", profile);
  app.setPath("sessionData", profile);
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }
  let window;
  let tray;
  let quitting = false;
  const show = () => {
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  app.on("second-instance", show);
  app.on("activate", show);
  app.on("before-quit", () => {
    quitting = true;
    tray?.destroy();
  });
  app.on("window-all-closed", () => app.quit());

  const control = localHostControl(
    {
      dataDirectory,
      stateDatabasePath,
      clientDirectory,
      diagnosticsEnabled: !app.isPackaged,
    },
    {
      confirmStop: async (action) => {
        const verb = action === "stop" ? "Stop" : "Restart";
        const result = await dialog.showMessageBox(window, {
          type: "warning",
          buttons: ["Cancel", verb],
          defaultId: 0,
          cancelId: 0,
          message: `${verb} the local host?`,
          detail:
            "All clients will disconnect. Running agents and terminals on this host will stop.",
        });
        return result.response === 1;
      },
      showLog: (file) => shell.showItemInFolder(file),
      openWeb: (url) => shell.openExternal(url),
    },
  );
  let busy = false;
  ipcMain.handle("host-manager", async (event, action, payload) => {
    if (!window || event.senderFrame !== window.webContents.mainFrame)
      throw new Error("Unknown window.");
    if (action === "status") return control.status();
    if (busy) throw new Error("Another action is in progress.");
    busy = true;
    try {
      await control.perform(action, payload);
      return await control.status();
    } finally {
      busy = false;
    }
  });

  app
    .whenReady()
    .then(async () => {
      window = new BrowserWindow({
        title,
        icon,
        width: 494,
        height: 635,
        minWidth: 415,
        minHeight: 465,
        show: false,
        autoHideMenuBar: true,
        webPreferences: {
          preload: asset("preload.cjs"),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      window.webContents.on("will-navigate", (event) => event.preventDefault());
      await window.loadFile(asset("index.html"));
      show();
      try {
        tray = new Tray(
          nativeImage.createFromPath(icon).resize({ width: 16, height: 16 }),
        );
        tray.setToolTip(title);
        tray.on("click", show);
        tray.setContextMenu(
          Menu.buildFromTemplate([
            { label: "Open Host Manager", click: show },
            { label: "Quit Host Manager", click: () => app.quit() },
          ]),
        );
        window.on("close", (event) => {
          if (quitting) return;
          event.preventDefault();
          if (process.platform === "linux") window.minimize();
          else window.hide();
        });
      } catch (error) {
        console.warn("Host Manager tray unavailable", error);
      }
    })
    .catch((error) => {
      dialog.showErrorBox(title, error.message);
      app.exit(1);
    });
}
