import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DESKTOP_SYNC_CHANNELS,
  desktopChannel,
} from "@dream/desktop-shared/desktop-channels.js";
import { isClientLocalUrl } from "@dream/desktop-shared/preview-url.js";
import {
  configureHostDataDirectory,
  createHost,
  findRunningHost,
  HOST_VERSION,
  resolveStateDatabasePath,
  setBrowserBridge,
  stopRunningDaemon,
} from "@dream/host";
import { acquireStateLock } from "@dream/host/storage";
import { localHostControl } from "@dream/local-host-manager/control.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import {
  app,
  BrowserWindow,
  ClipboardItem,
  clipboard,
  dialog,
  autoUpdater as electronAutoUpdater,
  ipcMain,
  Menu,
  Notification,
  nativeImage,
  nativeTheme,
  safeStorage,
  shell,
  Tray,
} from "electron";
import getPort from "get-port";
import { configureApplicationMenu } from "./app-menu.js";
import { APP_USER_DATA_DIR_NAME, resolveDesktopAppPaths } from "./app-paths.js";
import { captureAppScreenshot } from "./app-screenshot.js";
import { createBrowserAgentBridge } from "./browser-agent-bridge.js";
import { createBrowserSessionManager } from "./browser-sessions.js";
import { createDeviceCredentials } from "./connections/device-credentials.js";
import { createHttpsRoutes } from "./connections/https-route.js";
import {
  createDesktopHandlers,
  isHttpUrl,
  registerDesktopHandlers,
} from "./desktop-handlers.js";
import {
  createHomeHostAttachment,
  withInProcessFallback,
} from "./desktop-host.js";
import { createDesktopLaunch } from "./desktop-launch.js";
import { createDesktopLifecycle } from "./desktop-lifecycle.js";
import { createTrayMode, homeHostKeepsRemoteAccess } from "./desktop-tray.js";
import { createDevLogger, publishDevSession } from "./dev-inspection.js";
import { createDraftConfirmation } from "./draft-confirmation.js";
import { detectAvailableEditors, openProjectInEditor } from "./editors.js";
import { keepEncryptionKey } from "./encryption-key.js";
import { nextChoice, openExternal } from "./external-host.js";
import { recoverHost, requestCode } from "./host-setup.js";
import { secureInlineFrames } from "./inline-frames.js";
import { applyDevelopmentDatabasePath } from "./load-env.js";
import { createRendererServerManager } from "./renderer-server.js";
import { createRendererUnloadGuard } from "./renderer-unload-guard.js";
import { createThemeStore } from "./theme-store.js";
import { initializeAutoUpdater } from "./updater.js";
import { attachHelloView } from "./window-hello.js";
import { configureDetachedDevToolsShortcuts } from "./window-shortcuts.js";
import { prepareWorkspaceDatabase } from "./workspace-database.js";
import {
  closeWorkspaceDatabase,
  createWorkspaceSaveQueue,
  importLegacyStateDatabase,
  installIdConfigValue,
  loadPersistedThemePreference,
  readOrCreatePersistedInstallId,
  themePreferenceConfigValue,
} from "./workspace-state.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.join(__dirname, "..");
const { dataDirectory: APP_USER_DATA_PATH, icon: appIconPath } =
  resolveDesktopAppPaths({ app, rootDir: ROOT_DIR });

const isDevelopment = process.env.NODE_ENV === "development";
if (isDevelopment && !app.isPackaged) {
  applyDevelopmentDatabasePath(APP_USER_DATA_PATH);
}
const devInspectionEnabled = isDevelopment && !app.isPackaged;
let devLogger = null;
const devToolsPort = Number(process.env.DREAM_DEVTOOLS_PORT);
if (
  devInspectionEnabled &&
  Number.isInteger(devToolsPort) &&
  devToolsPort > 0 &&
  devToolsPort <= 65535
) {
  app.commandLine.appendSwitch("remote-debugging-address", "127.0.0.1");
  app.commandLine.appendSwitch("remote-debugging-port", String(devToolsPort));
}

// Diagnostic only: opt-in via env var to test whether software rendering is
// caused by Chromium's GPU blocklist (do NOT enable in production builds —
// blocklist entries exist because the matched configs crash or misrender).
if (process.env.DREAM_IGNORE_GPU_BLOCKLIST === "1") {
  app.commandLine.appendSwitch("ignore-gpu-blocklist");
  console.warn(
    "[gpu] --ignore-gpu-blocklist enabled via DREAM_IGNORE_GPU_BLOCKLIST (diagnostic mode)",
  );
}
const APP_NAME = "Dream";
const APP_ID = "ai.dreamdream.dream";
const APP_SESSION_DATA_ROOT = path.join(
  app.getPath("temp"),
  APP_USER_DATA_DIR_NAME,
);
const APP_SESSION_DATA_PATH = path.join(
  APP_SESSION_DATA_ROOT,
  `session-${process.pid}`,
);
app.setName(APP_NAME);
if (process.platform === "win32") {
  app.setAppUserModelId(APP_ID);
}
mkdirSync(APP_USER_DATA_PATH, { recursive: true });
mkdirSync(APP_SESSION_DATA_PATH, { recursive: true });
app.setPath("userData", APP_USER_DATA_PATH);
// Keep Chromium caches per process so parallel launches do not lock user data.
app.setPath("sessionData", APP_SESSION_DATA_PATH);
keepEncryptionKey({
  sessionData: APP_SESSION_DATA_PATH,
  userData: APP_USER_DATA_PATH,
});

// Remove orphaned session-<pid> temp folders left by previous exited launches.
const sweepStaleSessionDataDirs = async () => {
  try {
    const entries = await readdir(APP_SESSION_DATA_ROOT, {
      withFileTypes: true,
    });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const match = /^session-(\d+)$/.exec(entry.name);
      if (!match) continue;
      const pid = Number(match[1]);
      if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
      let alive = false;
      try {
        process.kill(pid, 0);
        alive = true;
      } catch (error) {
        alive = error?.code === "EPERM";
      }
      if (!alive) {
        await rm(path.join(APP_SESSION_DATA_ROOT, entry.name), {
          force: true,
          recursive: true,
        }).catch(() => {});
      }
    }
  } catch {
    // Best-effort temp cleanup.
  }
};
void sweepStaleSessionDataDirs();

let starting = true;
app.on("window-all-closed", () => {
  if (!starting && (process.platform !== "darwin" || isDevelopment)) app.quit();
});
function relaunch() {
  process.env.DREAM_DB_PATH = resolveStateDatabasePath();
  app.relaunch();
}
/** Stops the Host that runs from this app, not one the user installed. */
async function stopDesktopHost() {
  const found = await findRunningHost(resolveStateDatabasePath());
  if (found?.owner === "desktop") await stopRunningDaemon(found.runDirectory);
}
async function boot() {
  // The launch and quit sequence (desktop-launch.js): the workspace database
  // and its lock, the save queue and the home host here, before either
  // writer starts; the renderer server, remote access and the install id once
  // Electron is ready; the ordered teardown at quit.
  const launch = createDesktopLaunch({
    appName: APP_NAME,
    electron: { app, dialog },
    env: process.env,
    exit: (code) => process.exit(code),
    hosts: {
      createHomeHostAttachment: (options) =>
        createHomeHostAttachment({
          ...options,
          onUpgradeRequired: openHostManager,
        }),
      createHost,
      withInProcessFallback,
    },
    independent: true,
    // Asks the running Dream to show its window; false when it cannot be asked
    // (a version from before it listened).
    showRunning: () => app.isPackaged && !app.requestSingleInstanceLock(),
    isDevelopment,
    paths: {
      appDir: __dirname,
      dataDirectory: APP_USER_DATA_PATH,
    },
    persistence: {
      acquireStateLock,
      closeWorkspaceDatabase,
      configureHostDataDirectory,
      createWorkspaceSaveQueue,
      importLegacyStateDatabase,
      installIdConfigValue,
      prepareWorkspaceDatabase,
      readOrCreatePersistedInstallId,
      resolveStateDatabasePath,
    },
    renderer: { createRendererServerManager, getPort },
    version: HOST_VERSION,
  });
  const prepared = await launch.prepare((profile) =>
    openExternal({
      profile,
      routes: createHttpsRoutes({
        credentials: createDeviceCredentials({
          file: profile.credentialsFile,
          safeStorage,
        }),
      }),
      requestCode,
      deviceName: os.hostname(),
      recover: (error, choice, needsCode) =>
        recoverHost(profile, error, choice, relaunch, needsCode),
    }),
  );
  if (!prepared) {
    app.quit();
    return;
  }
  const {
    host,
    profile,
    externalOrigin,
    hostMode: currentHostMode,
    saveQueue: stateSaveQueue,
    workspaceDatabasePath: WORKSPACE_DATABASE_PATH,
  } = prepared;

  let mainWindow = null;
  let updateManager = null;
  let installId = null;

  // The saved theme preferences (theme-store.js), and the window's
  // background painted from them.
  const themes = createThemeStore({
    load: () =>
      loadPersistedThemePreference({ databasePath: WORKSPACE_DATABASE_PATH }),
    save: (preferences) => {
      stateSaveQueue
        .write("config", themePreferenceConfigValue(preferences))
        .catch((error) => {
          console.error("Failed to save theme preference:", error);
        });
    },
  });

  function getAliveMainWindow() {
    return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  }

  function sendToRenderer(channel, payload) {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }

    mainWindow.webContents.send(channel, payload);
  }

  const browserSessionManager = createBrowserSessionManager({
    getMainWindow: () => mainWindow,
    sendToRenderer,
  });

  // Lets agent tools (packages/host/src/api/chat/browser-tools.js) drive the renderer's
  // browser tabs. The API layer reads it through the browser-bridge holder.
  const browserAgentBridge = createBrowserAgentBridge({ sendToRenderer });
  if (!externalOrigin) setBrowserBridge(browserAgentBridge);

  const processSessionManager = host.processSessions;

  // Stop desktop-owned terminals before unload. With a detached host the
  // desktop owns no processes, so its guard only reloads/detaches the page.
  const rendererUnloadGuard = createRendererUnloadGuard({
    processes: processSessionManager,
  });

  const confirmDraftsBridge = createDraftConfirmation({
    send: (requestId) =>
      sendToRenderer(desktopChannel("onConfirmEditorDrafts"), { requestId }),
    async onTimeout(win, signal, phase) {
      const { response } = await dialog.showMessageBox(win, {
        type: "warning",
        message:
          phase === "save-failed"
            ? "Could not save your workspace."
            : phase === "saving"
              ? "Saving your workspace is taking longer than expected."
              : "The editor is taking too long to respond.",
        detail:
          "Cancel and try again to keep your work. Continuing may discard unsaved changes.",
        buttons: ["Cancel", "Discard changes and continue"],
        defaultId: 0,
        cancelId: 0,
        signal,
      });
      return response === 1;
    },
  });

  async function confirmEditorDrafts() {
    const win = getAliveMainWindow();
    if (
      !win ||
      win.webContents.isCrashed() ||
      !isRendererNavigation(win.webContents.getURL())
    )
      return true;
    if (trayMode.inTray()) trayMode.showWindow();
    return confirmDraftsBridge.confirm(win);
  }

  async function reloadMainWindow(browserWindow, options) {
    // The macOS menu also receives reload commands from the Usage window.
    if (browserWindow && browserWindow !== mainWindow) return;
    if (!(await confirmEditorDrafts())) return;
    const targetWindow =
      browserWindow && !browserWindow.isDestroyed()
        ? browserWindow
        : getAliveMainWindow();
    return rendererUnloadGuard.reload(targetWindow?.webContents, options);
  }

  // The renderer runs the capture (via app:capture-screenshot) so it can first
  // hide its own screenshot toast and keep it out of the image.
  function requestAppScreenshot() {
    sendToRenderer(desktopChannel("onAppScreenshotRequested"));
  }

  function getUrlOrigin(value) {
    try {
      return new URL(value).origin;
    } catch {
      return null;
    }
  }

  function isRendererNavigation(url) {
    const rendererServerManager = launch.rendererServer();
    if (!rendererServerManager) {
      return false;
    }

    const targetOrigin = getUrlOrigin(url);
    const rendererOrigin = getUrlOrigin(rendererServerManager.getUrl());

    if (!targetOrigin || !rendererOrigin) {
      return false;
    }

    return targetOrigin === rendererOrigin;
  }

  async function configureRendererProxy(webContents) {
    try {
      const proxyConfig = isDevelopment
        ? { mode: "direct" }
        : {
            mode: "system",
            proxyBypassRules: "localhost,127.0.0.1,::1,<local>",
          };

      await webContents.session.setProxy(proxyConfig);

      await webContents.session.forceReloadProxyConfig();
    } catch (error) {
      console.error("Failed to configure renderer proxy settings:", error);
    }
  }

  function openHostManager() {
    const args = app.isPackaged ? [] : [path.join(__dirname, "entry.js")];
    const child = spawn(process.execPath, [...args, "--host-manager"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, DREAM_DB_PATH: resolveStateDatabasePath() },
    });
    child.once("error", (error) =>
      dialog.showErrorBox("Could not open Dream Host Manager", error.message),
    );
    child.unref();
  }

  async function createMainWindow() {
    mainWindow = new BrowserWindow({
      backgroundColor: themes.windowBackground(nativeTheme.shouldUseDarkColors),
      height: 1080,
      minHeight: 720,
      minWidth: 1180,
      icon:
        process.platform === "darwin" || !existsSync(appIconPath)
          ? undefined
          : appIconPath,
      show: false,
      title: APP_NAME,
      titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "hidden",
      ...(process.platform !== "darwin" && { frame: false }),
      trafficLightPosition:
        process.platform === "darwin" ? { x: 14, y: 14 } : undefined,
      webPreferences: {
        additionalArguments: ["--dream-isolated-html"],
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        preload: path.join(__dirname, "preload.js"),
        sandbox: false,
        spellcheck: false,
        webviewTag: true,
      },
      width: 1920,
    });

    secureInlineFrames(mainWindow.webContents);

    if (externalOrigin) {
      mainWindow.webContents.on(
        "will-attach-webview",
        (event, _prefs, params) => {
          if (isClientLocalUrl(params.src)) event.preventDefault();
        },
      );
      mainWindow.webContents.on("did-attach-webview", (_event, guest) => {
        const block = (event, url) => {
          if (isClientLocalUrl(url)) event.preventDefault();
        };
        guest.on("will-navigate", block);
        guest.on("will-frame-navigate", (event, details) =>
          block(event, event.url ?? details?.url ?? details),
        );
        guest.on("will-redirect", block);
        guest.setWindowOpenHandler(({ url }) => ({
          action: isClientLocalUrl(url) ? "deny" : "allow",
        }));
      });
    }
    mainWindow.once("ready-to-show", () => {
      mainWindow.show();
    });

    mainWindow.webContents.setWindowOpenHandler(
      ({ url, frameName, referrer }) => {
        if (
          url === "about:blank" &&
          frameName === "dream-usage" &&
          isRendererNavigation(referrer.url)
        ) {
          return {
            action: "allow",
            overrideBrowserWindowOptions: {
              backgroundColor: themes.windowBackground(
                nativeTheme.shouldUseDarkColors,
              ),
              frame: false,
              icon:
                process.platform === "darwin" || !existsSync(appIconPath)
                  ? undefined
                  : appIconPath,
              minHeight: 200,
              minWidth: 340,
              useContentSize: true,
              webPreferences: { nodeIntegration: false, webviewTag: false },
            },
          };
        }
        if (isHttpUrl(url) && !(externalOrigin && isClientLocalUrl(url))) {
          shell.openExternal(url);
        }
        return { action: "deny" };
      },
    );
    // Usage is rendered by the opener. It never loads a page of its own.
    mainWindow.webContents.on("did-create-window", (child) => {
      if (process.platform !== "darwin") child.removeMenu();
      child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      child.webContents.on("will-frame-navigate", (event) =>
        event.preventDefault(),
      );
    });

    mainWindow.webContents.on("will-navigate", (event, url) => {
      if (isRendererNavigation(url)) {
        event.preventDefault();
        void confirmEditorDrafts()
          .then(async (approved) => {
            if (!approved) return;
            await rendererUnloadGuard.stopProcesses();
            await getAliveMainWindow()?.loadURL(url);
          })
          .catch((error) =>
            console.error("Unable to navigate renderer", error),
          );
        return;
      }

      event.preventDefault();

      if (isHttpUrl(url) && !(externalOrigin && isClientLocalUrl(url))) {
        shell.openExternal(url);
      }
    });

    mainWindow.webContents.on(
      "did-start-navigation",
      (_event, url, isInPlace, isMainFrame) => {
        if (!isMainFrame || isInPlace || !isRendererNavigation(url)) {
          return;
        }

        // Safety net for reload paths that skip will-navigate (e.g. DevTools
        // reload, webContents.reload after cleanup, some Chromium reload paths).
        void rendererUnloadGuard.stopProcesses();
      },
    );

    mainWindow.webContents.on("render-process-gone", () => {
      void rendererUnloadGuard.stopProcesses();
    });

    lifecycle.watchWindow(mainWindow);

    mainWindow.on("closed", () => {
      browserAgentBridge.reset();
      mainWindow = null;
    });

    await configureRendererProxy(mainWindow.webContents);

    if (!isDevelopment)
      attachHelloView(mainWindow, app.getVersion(), installId);

    mainWindow.loadURL(launch.rendererServer().getUrl()).catch((error) => {
      console.error("Failed to load renderer:", error);
    });
  }

  ipcMain.on(DESKTOP_SYNC_CHANNELS.apiSessionToken, (event) => {
    const apiSessionToken = launch.rendererServer()?.getApiSessionToken();
    if (!apiSessionToken) {
      console.error(
        "API session token requested before renderer server startup.",
      );
      event.returnValue = "";
      return;
    }

    event.returnValue = apiSessionToken;
  });

  ipcMain.on(DESKTOP_SYNC_CHANNELS.initialThemePreferences, (event) => {
    event.returnValue = themes.get();
  });

  ipcMain.on(DESKTOP_SYNC_CHANNELS.externalOrigin, (event) => {
    event.returnValue = externalOrigin ?? null;
  });
  ipcMain.on(DESKTOP_SYNC_CHANNELS.hostMode, (event) => {
    event.returnValue = currentHostMode();
  });

  // In-process fallback only. A detached host has its own lifetime.
  const trayMode = createTrayMode({
    buildMenu: (items) => Menu.buildFromTemplate(items),
    // Asked at each close, of the home host the window is using.
    shouldKeepInTray: async () => {
      if (currentHostMode() !== "in-process") return false;
      const server = launch.rendererServer();
      if (!server) return false;
      const token = server.getApiSessionToken();
      const base = `http://127.0.0.1:${server.getApiServerPort()}`;
      return homeHostKeepsRemoteAccess({
        token,
        url: `${base}${HOST_ROUTES.remoteAccess.path}`,
      });
    },
    // A Linux desktop may show no tray icon at all: the window stays in the
    // taskbar there.
    putAway: (window) =>
      process.platform === "linux" ? window.minimize() : window.hide(),
    createTray: () => {
      const icon = existsSync(appIconPath)
        ? nativeImage
            .createFromPath(appIconPath)
            .resize({ height: 16, width: 16 })
        : nativeImage.createEmpty();
      return new Tray(icon);
    },
    getWindow: getAliveMainWindow,
    quit: () => app.quit(),
  });

  // Listens for a second launch (showRunning). The workspace lock is what keeps
  // two apart, so one on another database still runs beside this one.
  if (app.isPackaged) app.requestSingleInstanceLock();
  app.on("second-instance", () => {
    // Still starting: the window shows itself once it is ready.
    if (!starting) trayMode.showWindow();
  });

  const lifecycle = createDesktopLifecycle({
    relaunch,
    app,
    confirmEditorDrafts,
    currentHostMode,
    trayMode,
    stopUpdates: () => updateManager?.stop(),
    launch,
  });

  // Every desktop method the renderer calls (desktop-handlers.js), on its
  // channel (@dream/desktop-shared/desktop-channels.js).
  const desktop = createDesktopHandlers({
    browserSessions: browserSessionManager,
    captureAppScreenshot,
    confirmDrafts: confirmDraftsBridge,
    editors: { detect: detectAvailableEditors, open: openProjectInEditor },
    electron: { ClipboardItem, clipboard, dialog, Notification, shell },
    files: {
      exists: existsSync,
      writeFile: (filePath, contents) => writeFile(filePath, contents, "utf8"),
    },
    getPath: (name) => app.getPath(name),
    getWindow: getAliveMainWindow,
    reloadWindow: () => {
      void reloadMainWindow(null, { ignoreCache: true });
    },
    externalOrigin,
    // The renderer confirms before it asks to stop or restart.
    localHost: localHostControl(
      {
        dataDirectory: APP_USER_DATA_PATH,
        diagnosticsEnabled: !app.isPackaged,
        stateDatabasePath: resolveStateDatabasePath(),
      },
      {
        confirmStop: async () => true,
        showLog: (file) => shell.showItemInFolder(file),
      },
    ),
    restartWithHost: (value) =>
      lifecycle.restart(nextChoice(profile.read(), value)),

    sendToRenderer,

    state: {
      loadWorkspace: () => stateSaveQueue.read("workspace"),
      saveWorkspaceChanges: (changes) =>
        stateSaveQueue.write("workspace-changes", changes),
    },
    systemPrefersDark: () => nativeTheme.shouldUseDarkColors,
    themes,
    trayMode,
  });
  registerDesktopHandlers(ipcMain, desktop.handlers);

  nativeTheme.on("updated", () => {
    desktop.paintWindowBackground();
  });

  const projectRoot = path.resolve(__dirname, "..");
  if (devInspectionEnabled) {
    devLogger = await createDevLogger(projectRoot).catch(() => null);
  }
  configureDetachedDevToolsShortcuts({
    app,
    getWindow: getAliveMainWindow,
    requestAppScreenshot,
    reloadMainWindow,
  });
  configureApplicationMenu(app, APP_NAME, {
    onOpenHostManager: externalOrigin ? undefined : openHostManager,
    onCaptureScreenshot: requestAppScreenshot,
    onForceReload: (browserWindow) => {
      void reloadMainWindow(browserWindow, { ignoreCache: true });
    },
    onReload: (browserWindow) => {
      void reloadMainWindow(browserWindow);
    },
  });

  if (process.platform === "darwin" && existsSync(appIconPath)) {
    app.dock?.setIcon(appIconPath);
  }

  // The ports, the host and the renderer, then remote access once the
  // host listens (desktop-launch.js).
  const { hostListening, rendererServer: rendererServerManager } =
    await launch.start({
      onRendererOutput: devLogger
        ? (text) => devLogger.log("vite", text)
        : undefined,
    });
  if (devInspectionEnabled) {
    await publishDevSession(projectRoot, {
      kind: "electron",
      rendererUrl: rendererServerManager.getUrl(),
      apiUrl: `http://127.0.0.1:${rendererServerManager.getApiServerPort()}`,
      debugUrl: app.commandLine.hasSwitch("remote-debugging-port")
        ? `http://127.0.0.1:${app.commandLine.getSwitchValue("remote-debugging-port")}/json/list`
        : null,
      logPath: devLogger?.logPath ?? null,
    }).catch((error) => console.warn("Cannot publish dev session:", error));
  }

  installId = launch.readInstallId();

  await createMainWindow();
  starting = false;
  if (devLogger) {
    mainWindow.webContents.on("console-message", (details) => {
      if (details.frame === mainWindow.webContents.mainFrame)
        devLogger.log(`renderer:${details.level}`, details.message);
    });
  }

  updateManager = initializeAutoUpdater({
    app,
    getMainWindow: () => mainWindow,
    ipcMain,
    isDevelopment,
    quitForUpdate: (install) =>
      lifecycle.quitForUpdate(async () => {
        // The Host outlives the window but runs from the install folder.
        await stopDesktopHost().catch((error) =>
          console.error("Could not stop the host before updating:", error),
        );
        install();
      }),
  });

  app.on("activate", () => {
    if (trayMode.inTray()) trayMode.showWindow();
    else if (BrowserWindow.getAllWindows().length === 0) {
      void createMainWindow();
    }
  });

  // A host that could not start, nor fall back to this process, still
  // ends the launch (below), now with the window already shown.
  await hostListening;
  // Installing an update closes the windows before "before-quit": they close
  // for real, even with a schedule kept in the tray. Emitted only once the
  // install goes ahead (on every platform, electron-updater included).
  electronAutoUpdater.on("before-quit-for-update", () =>
    trayMode.markQuitting(),
  );
}
app
  .whenReady()
  .then(boot)
  .catch((error) => {
    dialog.showErrorBox("Could not start Dream", error.message);
    app.quit();
  });
