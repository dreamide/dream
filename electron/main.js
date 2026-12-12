import "./load-env.js";
import { existsSync, mkdirSync } from "node:fs";
import { readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DESKTOP_SYNC_CHANNELS,
  desktopChannel,
} from "@dream/desktop-shared/desktop-channels.js";
import {
  configureHostDataDirectory,
  createHost,
  disableLocalHostRelay,
  enableLocalHostRelay,
  HOST_VERSION,
  readLocalHostInfo,
  resolveStateDatabasePath,
  setBrowserBridge,
} from "@dream/host";
import { acquireStateLock } from "@dream/host/storage";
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
  WebContentsView,
} from "electron";
import getPort from "get-port";
import {
  configureApplicationMenu,
  toggleWebContentsDevToolsDetached,
} from "./app-menu.js";
import {
  captureAppScreenshot,
  isAppScreenshotShortcut,
} from "./app-screenshot.js";
import { createBrowserAgentBridge } from "./browser-agent-bridge.js";
import { createBrowserSessionManager } from "./browser-sessions.js";
import { createDesktopHostConnections } from "./connections/desktop-connections.js";
import { createDeviceCredentials } from "./connections/device-credentials.js";
import { createHttpsRoutes } from "./connections/https-route.js";
import { createRelayConfig } from "./connections/relay-config.js";
import { createRelayRoutes } from "./connections/relay-route.js";
import {
  createDesktopHandlers,
  desktopDeviceName,
  isHttpUrl,
  registerDesktopHandlers,
} from "./desktop-handlers.js";
import {
  createHomeHostAttachment,
  withInProcessFallback,
} from "./desktop-host.js";
import { createDesktopLaunch } from "./desktop-launch.js";
import { createTrayMode, homeHostKeepsRemoteAccess } from "./desktop-tray.js";
import { createDevLogger, publishDevSession } from "./dev-inspection.js";
import { detectAvailableEditors, openProjectInEditor } from "./editors.js";
import { getHelloUrl, isHelloDisabled } from "./hello.js";
import { createRendererServerManager } from "./renderer-server.js";
import {
  createRendererUnloadGuard,
  getReloadShortcutOptions,
} from "./renderer-unload-guard.js";
import { DEV_RUNTIME_VERSION } from "./ssh/host-install.js";
import { createSshPromptBroker } from "./ssh/prompt-broker.js";
import { readSshConfigHosts } from "./ssh/ssh-config-hosts.js";
import { createThemeStore } from "./theme-store.js";
import { initializeAutoUpdater } from "./updater.js";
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
const appIconFileName = process.platform === "win32" ? "icon.ico" : "icon.png";
const appIconPath = app.isPackaged
  ? path.join(process.resourcesPath, appIconFileName)
  : path.join(__dirname, "..", "public", appIconFileName);

const isDevelopment = process.env.NODE_ENV === "development";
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
const APP_USER_DATA_DIR_NAME = "dreamide";
const APP_USER_DATA_PATH = path.join(
  app.getPath("appData"),
  APP_USER_DATA_DIR_NAME,
);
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

// The launch and quit sequence (desktop-launch.js): the workspace database
// and its lock, the save queue and the home host here, before either
// writer starts; the renderer server, remote access and the install id once
// Electron is ready; the ordered teardown at quit.
const launch = createDesktopLaunch({
  appName: APP_NAME,
  electron: { app, dialog },
  env: process.env,
  exit: (code) => process.exit(code),
  // Created below, after the home host; used only once the host runs.
  getConnections: () => desktopConnections,
  hosts: { createHomeHostAttachment, createHost, withInProcessFallback },
  isDevelopment,
  paths: {
    appDir: __dirname,
    clientDirectory: path.join(__dirname, "..", "dist"),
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
// A workspace another desktop holds has ended the launch here (exit 1).
const {
  host,
  hostMode: currentHostMode,
  saveQueue: stateSaveQueue,
  workspaceDatabasePath: WORKSPACE_DATABASE_PATH,
} = launch.prepare();

let mainWindow = null;
let updateManager = null;
let installId = null;
let helloView = null;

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
setBrowserBridge(browserAgentBridge);

const processSessionManager = host.processSessions;

// Logical host connections select routes behind the desktop adapter. SSH
// prompts (passwords, 2FA, unknown keys) still go through the window.
const sshPrompts = createSshPromptBroker({
  canAsk: () => getAliveMainWindow() !== null,
  send: (prompt) => sendToRenderer(desktopChannel("onHostPrompt"), prompt),
});

const relayConfig = createRelayConfig({
  file: `${WORKSPACE_DATABASE_PATH}.relay-config.json`,
  legacyAccountFile: `${WORKSPACE_DATABASE_PATH}.relay-account.json`,
  safeStorage,
});

const defaultRelayName = () => {
  const host = os.hostname().trim().split(".")[0] || "Computer";
  return isDevelopment ? `${host.slice(0, 74)} (Dev)` : host.slice(0, 80);
};

// The relay owns custom labels, including edits made on another desktop.
const localRelayMachine = async (machineId, publicKey) => {
  const { machines, relayUrl } = await relayConfig.listMachines();
  if (relayConfig.getConfig().relayUrl !== relayUrl) {
    throw new Error("Dream Relay changed while looking up this machine.");
  }
  return machines.find((m) => m.id === machineId && m.publicKey === publicKey);
};

const upgradeRelayName = async (server) => {
  if (!relayConfig.getConfig().configured) return;
  const info = await readLocalHostInfo({
    port: server.getApiServerPort(),
    token: server.getApiSessionToken(),
  });
  const machine = await localRelayMachine(info.hostId, info.publicKey);
  if (machine?.name === desktopDeviceName(os.hostname())) {
    await relayConfig.renameMachine(info.hostId, defaultRelayName());
  }
};

const relayRoutes = createRelayRoutes({
  getCredentials: () => relayConfig.getCredentials(),
});

const desktopConnections = createDesktopHostConnections({
  httpsRoutes: createHttpsRoutes({
    credentials: createDeviceCredentials({
      file: `${WORKSPACE_DATABASE_PATH}.device-credentials`,
      safeStorage,
    }),
  }),
  relayRoutes,
  onPrompt: (prompt) => sshPrompts.ask(prompt),
  onStatus: (status) => {
    console.log(
      `[connections] ${status.hostId}: ${status.state}${status.routeId ? ` via ${status.routeId}` : ""}${status.error ? ` (${status.error})` : ""}`,
    );
    sendToRenderer(desktopChannel("onHostStatus"), {
      error: status.error ?? null,
      hostId: status.hostId,
      refusal: status.refusal ?? null,
      state: status.state,
      routeId: status.routeId,
      routes: status.routes,
      version: status.endpoint?.version ?? null,
    });
  },
  stateDirectory: path.join(os.homedir(), ".dream", "ssh"),
  // Every SSH host gets the Host version this desktop ships installed. A
  // development build has nothing published: its runtime is built on the
  // host from the working tree (pnpm host:install-dev <target>).
  runtimeVersion: app.isPackaged ? HOST_VERSION : DEV_RUNTIME_VERSION,
});

function isDevToolsShortcut(input) {
  const key = typeof input?.key === "string" ? input.key.toLowerCase() : "";
  return (
    input?.type === "keyDown" &&
    key === "i" &&
    input.control &&
    input.shift &&
    !input.alt &&
    !input.meta
  );
}

// Stop desktop-owned terminals before unload. With a detached host the
// desktop owns no processes, so its guard only reloads/detaches the page.
const rendererUnloadGuard = createRendererUnloadGuard({
  processes: processSessionManager,
});

let checkingDrafts = false;
async function confirmEditorDrafts() {
  const win = getAliveMainWindow();
  if (
    !win ||
    win.webContents.isCrashed() ||
    !isRendererNavigation(win.webContents.getURL())
  )
    return true;
  if (checkingDrafts) return false;
  checkingDrafts = true;
  try {
    if (trayMode.inTray()) trayMode.showWindow();
    return await win.webContents.executeJavaScript(
      "window.confirmEditorDrafts?.() ?? true",
    );
  } catch (error) {
    console.error("Unable to check editor drafts", error);
    return win.isDestroyed() || win.webContents.isCrashed();
  } finally {
    checkingDrafts = false;
  }
}

async function reloadMainWindow(browserWindow, options) {
  if (!(await confirmEditorDrafts())) return;
  const targetWindow =
    browserWindow && !browserWindow.isDestroyed()
      ? browserWindow
      : getAliveMainWindow();
  return rendererUnloadGuard.reload(targetWindow?.webContents, options);
}

// True for the main renderer and for <webview> guests embedded in it (the
// browser panel), so the shortcut works wherever focus is inside the app.
function belongsToMainWindow(contents) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  const mainContentsId = mainWindow.webContents.id;
  return (
    contents.id === mainContentsId ||
    contents.hostWebContents?.id === mainContentsId
  );
}

// The renderer runs the capture (via app:capture-screenshot) so it can first
// hide its own screenshot toast and keep it out of the image.
function requestAppScreenshot() {
  sendToRenderer(desktopChannel("onAppScreenshotRequested"));
}

function configureDetachedDevToolsShortcuts() {
  app.on("web-contents-created", (_event, contents) => {
    contents.on("before-input-event", (event, input) => {
      if (isDevToolsShortcut(input)) {
        event.preventDefault();
        toggleWebContentsDevToolsDetached(contents);
        return;
      }

      if (isAppScreenshotShortcut(input) && belongsToMainWindow(contents)) {
        event.preventDefault();
        requestAppScreenshot();
        return;
      }

      const reloadOptions = getReloadShortcutOptions(input);
      if (!reloadOptions) {
        return;
      }

      // DevTools can have focus while the user is trying to reload Dream.
      if (!mainWindow || mainWindow.isDestroyed()) {
        return;
      }
      const mainContents = mainWindow.webContents;
      if (
        contents.id !== mainContents.id &&
        contents.id !== mainContents.devToolsWebContents?.id
      ) {
        return;
      }

      event.preventDefault();
      void reloadMainWindow(mainWindow, reloadOptions);
    });
  });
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
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.js"),
      sandbox: false,
      spellcheck: false,
      webviewTag: true,
    },
    width: 1920,
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (isRendererNavigation(url)) {
      event.preventDefault();
      void confirmEditorDrafts()
        .then(async (approved) => {
          if (!approved) return;
          browserSessionManager.hideForRendererNavigation();
          await rendererUnloadGuard.stopProcesses();
          await getAliveMainWindow()?.loadURL(url);
        })
        .catch((error) => console.error("Unable to navigate renderer", error));
      return;
    }

    event.preventDefault();

    if (isHttpUrl(url)) {
      shell.openExternal(url);
    }
  });

  mainWindow.webContents.on(
    "did-start-navigation",
    (_event, url, isInPlace, isMainFrame) => {
      if (!isMainFrame || isInPlace || !isRendererNavigation(url)) {
        return;
      }

      browserSessionManager.hideForRendererNavigation();
      // Safety net for reload paths that skip will-navigate (e.g. DevTools
      // reload, webContents.reload after cleanup, some Chromium reload paths).
      void rendererUnloadGuard.stopProcesses();
    },
  );

  mainWindow.webContents.on("render-process-gone", () => {
    browserSessionManager.hideForRendererNavigation();
    void rendererUnloadGuard.stopProcesses();
  });

  // Throttle embedded-view layout during interactive resize. Windows fires
  // "resize" far more often than macOS during live drag-resize; running
  // applyState() per event causes main-process jank there.
  const RESIZE_THROTTLE_MS = 32;
  let resizeFrame = null;
  mainWindow.on("resize", () => {
    if (resizeFrame !== null) return;
    resizeFrame = setTimeout(() => {
      resizeFrame = null;
      browserSessionManager.applyState();
    }, RESIZE_THROTTLE_MS);
  });

  // Emitted once when an interactive resize ends (Windows/macOS): cancel any
  // pending throttled pass and sync the embedded views to the final bounds.
  mainWindow.on("resized", () => {
    if (resizeFrame !== null) {
      clearTimeout(resizeFrame);
      resizeFrame = null;
    }
    browserSessionManager.applyState();
  });

  // While remote access is enabled, closing hides the window to the tray.
  let closeApproved = false;
  mainWindow.on("close", (event) => {
    if (closeApproved || quitCleanupDone) return;
    trayMode.handleClose(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    const win = mainWindow;
    void confirmEditorDrafts().then((approved) => {
      if (!approved || !win || win.isDestroyed()) return;
      closeApproved = true;
      win.close();
    });
  });

  mainWindow.on("closed", () => {
    if (helloView && !helloView.webContents.isDestroyed()) {
      helloView.webContents.close();
    }
    helloView = null;
    browserSessionManager.reset();
    browserAgentBridge.reset();
    mainWindow = null;
  });

  await configureRendererProxy(mainWindow.webContents);

  if (!isDevelopment && !isHelloDisabled()) {
    const view = new WebContentsView({
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    helloView = view;
    let helloTimer = null;
    const disposeHelloView = () => {
      if (helloTimer !== null) {
        clearTimeout(helloTimer);
        helloTimer = null;
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        try {
          mainWindow.contentView.removeChildView(view);
        } catch {
          // Already detached.
        }
      }
      if (!view.webContents.isDestroyed()) {
        view.webContents.close();
      }
      if (helloView === view) {
        helloView = null;
      }
    };
    view.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    view.webContents.once("did-finish-load", disposeHelloView);
    view.webContents.once("did-fail-load", disposeHelloView);
    helloTimer = setTimeout(disposeHelloView, 15_000);
    helloTimer.unref?.();
    mainWindow.contentView.addChildView(view);
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    view.webContents
      .loadURL(
        getHelloUrl({
          currentVersion: app.getVersion(),
          installId,
        }),
      )
      .catch(disposeHelloView);
  }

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

ipcMain.on(DESKTOP_SYNC_CHANNELS.hostMode, (event) => {
  event.returnValue = currentHostMode();
});

// Keeping the desktop up in the tray for remote access (desktop-tray.js).
const trayMode = createTrayMode({
  buildMenu: (items) => Menu.buildFromTemplate(items),
  // Asked at each close, of the home host the window is using.
  shouldKeepInTray: async () => {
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

// Every desktop method the renderer calls (desktop-handlers.js), on its
// channel (@dream/desktop-shared/desktop-channels.js).
const desktop = createDesktopHandlers({
  browserSessions: browserSessionManager,
  captureAppScreenshot,
  editors: { detect: detectAvailableEditors, open: openProjectInEditor },
  electron: { ClipboardItem, clipboard, dialog, Notification, shell },
  files: {
    exists: existsSync,
    writeFile: (filePath, contents) => writeFile(filePath, contents, "utf8"),
  },
  getPath: (name) => app.getPath(name),
  getWindow: getAliveMainWindow,
  hostname: () => os.hostname(),
  reloadWindow: () => {
    void reloadMainWindow(null, { ignoreCache: true });
  },
  relay: {
    getConfig: () => relayConfig.getConfig(),
    connect: async (payload) => {
      const previousUrl = relayConfig.getConfig().relayUrl;
      const next = await relayConfig.connect(payload);
      if (previousUrl && previousUrl !== next.relayUrl) {
        relayRoutes.closeAll("Switched Dream Relay server.");
      }
      return next;
    },
    disconnect: async () => {
      relayRoutes.closeAll("Disconnected from Dream Relay.");
      const server = launch.rendererServer();
      if (server) {
        await disableLocalHostRelay({
          port: server.getApiServerPort(),
          token: server.getApiSessionToken(),
          clearCredentials: true,
          timeoutMs: 10_000,
        });
      }
      return relayConfig.disconnect();
    },
    listMachines: () => relayConfig.listMachines(),
    renameMachine: (machineId, name) =>
      relayConfig.renameMachine(machineId, name),
    deleteMachine: (machineId) => relayConfig.deleteMachine(machineId),
    enableThisMachine: async ({ name }) => {
      const server = launch.rendererServer();
      if (!server) throw new Error("Local host is not running yet.");
      return enableLocalHostRelay({
        port: server.getApiServerPort(),
        token: server.getApiSessionToken(),
        name: name || defaultRelayName(),
        register: async (info) => {
          if (name) return relayConfig.registerMachine(info);
          const existing = await localRelayMachine(
            info.machineId,
            info.publicKey,
          );
          if (existing && existing.name !== desktopDeviceName(os.hostname())) {
            return relayConfig.registerMachine({
              ...info,
              name: existing.name,
            });
          }
          return relayConfig.registerMachine(info);
        },
      });
    },
    disableThisMachine: async () => {
      const server = launch.rendererServer();
      if (!server) throw new Error("Local host is not running yet.");
      return disableLocalHostRelay({
        port: server.getApiServerPort(),
        token: server.getApiSessionToken(),
      });
    },
  },
  sendToRenderer,
  sshConfigHosts: () => readSshConfigHosts(),
  sshHosts: desktopConnections,
  sshPrompts,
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

app
  .whenReady()
  .then(async () => {
    const projectRoot = path.resolve(__dirname, "..");
    if (devInspectionEnabled) {
      devLogger = await createDevLogger(projectRoot).catch(() => null);
    }
    configureDetachedDevToolsShortcuts();
    configureApplicationMenu(app, APP_NAME, {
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
    if (devLogger) {
      mainWindow.webContents.on("console-message", (details) => {
        devLogger.log(`renderer:${details.level}`, details.message);
      });
    }

    updateManager = initializeAutoUpdater({
      app,
      getMainWindow: () => mainWindow,
      ipcMain,
      isDevelopment,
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
    void upgradeRelayName(rendererServerManager).catch((error) =>
      console.warn("Could not update the relay machine name:", error.message),
    );
  })
  .catch((error) => {
    console.error("Desktop startup failed:", error);
    dialog.showErrorBox("Could not start Dream", error.message);
    app.quit();
  });

// Installing an update closes the windows before "before-quit": they close
// for real, even with a schedule kept in the tray. Emitted only once the
// install goes ahead (on every platform, electron-updater included).
electronAutoUpdater.on("before-quit-for-update", () => trayMode.markQuitting());

// Electron does not wait for async "before-quit" listeners, so we must
// preventDefault, finish cleanup (including flushing any state save still
// queued in the worker), and then re-trigger quit ourselves. Without this,
// the final renderer-side persist could be lost on exit.
let quitCleanupDone = false;
let quitting = false;
app.on("before-quit", (event) => {
  if (quitCleanupDone) {
    return;
  }
  event.preventDefault();
  if (quitting) return;
  quitting = true;
  void confirmEditorDrafts().then((approved) => {
    if (!approved) {
      quitting = false;
      return;
    }
    trayMode.markQuitting();

    updateManager?.stop();

    // The host, the connections, the renderer server, the save queue's
    // flush, the database, then the workspace lock (desktop-launch.js).
    Promise.resolve()
      .then(() => launch.quit())
      .catch((error) => {
        console.error("Error during quit cleanup:", error);
      })
      .finally(() => {
        quitCleanupDone = true;
        app.quit();
      });
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin" || isDevelopment) {
    app.quit();
  }
});
