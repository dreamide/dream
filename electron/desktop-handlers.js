// @ts-check
// What the main process does for each desktop method the renderer calls
// (@dream/desktop-shared/desktop-channels.js), as plain functions of the call's payload.
// Everything Electron and the app provide is passed in, so the handlers are
// tested with fakes (desktop-handlers.test.js) and main.js only wires them:
// `registerDesktopHandlers` puts each one on its channel.
//
// Not here: the update methods (updater.js) and the browser agent's
// guest and command-result messages (browser-agent-bridge.js), which
// register themselves on the same table's channels.
import path from "node:path";
import { DESKTOP_METHODS } from "@dream/desktop-shared/desktop-channels.js";
import { isClientLocalUrl } from "@dream/desktop-shared/preview-url.js";

/** @typedef {import("@dream/desktop-shared/desktop-channels.js").DesktopMethod} DesktopMethod */

/**
 * @typedef {object} DesktopWindow
 * @property {() => boolean} isMinimized
 * @property {() => boolean} isMaximized
 * @property {() => void} minimize
 * @property {() => void} maximize
 * @property {() => void} unmaximize
 * @property {() => void} restore
 * @property {() => void} show
 * @property {() => void} focus
 * @property {() => void} close
 * @property {(color: string) => void} setBackgroundColor
 * @property {unknown} webContents
 */

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** @param {unknown} bytes */
export const isPngBytes = (bytes) =>
  bytes instanceof Uint8Array &&
  bytes.length > PNG_SIGNATURE.length &&
  PNG_SIGNATURE.every((value, index) => bytes[index] === value);

/** @param {string} value */
export const isHttpUrl = (value) => /^https?:\/\//i.test(value.trim());

/**
 * @param {any} payload
 * @returns {Record<string, any>}
 */
const fields = (payload) =>
  payload && typeof payload === "object" ? payload : {};

/**
 * @param {object} deps
 * @param {() => DesktopWindow | null} deps.getWindow The main window, while
 *   it is alive.
 * @param {() => void} deps.reloadWindow
 * @param {(channel: string, payload?: unknown) => void} deps.sendToRenderer
 * @param {object} deps.electron Electron's parts the handlers use.
 * @param {{ writeText: (text: string) => void, write: (items: unknown[]) => Promise<void> }} deps.electron.clipboard
 * @param {new (items: Record<string, Blob>) => unknown} deps.electron.ClipboardItem
 * @param {{ showSaveDialog: (...args: any[]) => Promise<{ canceled: boolean, filePath?: string }>, showOpenDialog: (...args: any[]) => Promise<{ canceled: boolean, filePaths: string[] }> }} deps.electron.dialog
 * @param {{ isSupported: () => boolean, new (options: { body: string, silent: boolean, title: string }): { on: (event: string, listener: () => void) => void, show: () => void } }} deps.electron.Notification
 * @param {{ openExternal: (url: string) => unknown, openPath: (path: string) => Promise<string>, showItemInFolder: (path: string) => void }} deps.electron.shell
 * @param {(name: "pictures") => string} deps.getPath
 * @param {{ exists: (path: string) => boolean, writeFile: (path: string, contents: string) => Promise<void> }} deps.files
 * @param {ReturnType<typeof import("./theme-store.js").createThemeStore>} deps.themes
 * @param {() => boolean} deps.systemPrefersDark
 * @param {{ loadWorkspace: () => unknown, saveWorkspaceChanges: (changes: unknown) => unknown }} deps.state
 * @param {{ update: (payload: unknown) => void, capturePage: (payload: unknown) => unknown }} deps.browserSessions
 * @param {{ detect: () => unknown, open: (options: { editorId: unknown, projectPath: unknown }) => unknown }} deps.editors
 * @param {(options: { chooseSavePath: (fileName: string) => Promise<string | null>, copyPng: (png: Uint8Array) => Promise<void>, webContents: unknown }) => Promise<{ status: string, filePath?: string }>} deps.captureAppScreenshot
 * @param {{ setLabels: (payload: unknown) => void }} [deps.trayMode] The
 *   tray that keeps the desktop up for remote access (desktop-tray.js).
 * @param {string | null} [deps.externalOrigin]
 * @param {() => boolean} [deps.allowLocalFiles]
 * @param {boolean} [deps.allowLocalManagement] Only for the trusted desktop window.
 * @param {(payload: unknown) => unknown} [deps.restartWithHost]
 * @param {{ status: (options?: { tail: boolean }) => Promise<unknown>, perform: (action: string, value?: unknown) => Promise<void> }} [deps.localHost]
 *   The Host on this computer (packages/host-manager/src/control.js).
 * @param {{ answer: (requestId: unknown, outcome: unknown) => void }} [deps.confirmDrafts]
 */
export const createDesktopHandlers = ({
  browserSessions,
  captureAppScreenshot,
  editors,
  electron: { ClipboardItem, clipboard, dialog, Notification, shell },
  files,
  getPath,
  getWindow,
  externalOrigin,
  allowLocalManagement = false,
  allowLocalFiles,
  localHost,
  restartWithHost,
  reloadWindow,
  sendToRenderer,
  state,
  systemPrefersDark,
  themes,
  trayMode,
  confirmDrafts,
}) => {
  /**
   * Electron 44 removed clipboard.writeImage; images go through the
   * W3C-style clipboard.write([ClipboardItem]) API instead.
   * @param {Uint8Array} png
   */
  const writePngToClipboard = (png) =>
    clipboard.write([
      new ClipboardItem({
        "image/png": new Blob([/** @type {BlobPart} */ (png)], {
          type: "image/png",
        }),
      }),
    ]);

  const paintWindowBackground = () => {
    getWindow()?.setBackgroundColor(
      themes.windowBackground(systemPrefersDark()),
    );
  };

  // Folder of the last saved screenshot, so the next Save dialog opens
  // there; starts in the user's Pictures folder, not kept across launches.
  /** @type {string | null} */
  let lastScreenshotDirectory = null;
  // Paths saved this session; "Show in folder" only reveals these.
  /** @type {Set<string>} */
  const savedScreenshotPaths = new Set();

  /** @param {string} defaultFileName */
  const chooseScreenshotSavePath = async (defaultFileName) => {
    const window = getWindow();
    if (!window) return null;
    const directory = lastScreenshotDirectory ?? getPath("pictures");
    const result = await dialog.showSaveDialog(window, {
      defaultPath: path.join(directory, defaultFileName),
      filters: [{ extensions: ["png"], name: "PNG image" }],
      title: "Save screenshot",
    });
    return result.canceled || !result.filePath ? null : result.filePath;
  };

  // Shown notifications are held until they close: a collected
  // notification never delivers its click.
  /** @type {Set<unknown>} */
  const shownNotifications = new Set();

  const canUseLocalFiles = allowLocalFiles ?? (() => !externalOrigin);
  const requireLocalHost = () => {
    if ((!allowLocalManagement && !canUseLocalFiles()) || !localHost)
      throw new Error("This desktop uses an External Host.");
    return localHost;
  };

  /** @satisfies {Partial<Record<DesktopMethod, (payload: any) => unknown>>} */
  const handlers = {
    getLocalHostStatus: () => requireLocalHost().status(),
    controlLocalHost: async (/** @type {unknown} */ payload) => {
      const control = requireLocalHost();
      const { action, value } = fields(payload);
      if (action === "tail") return control.status({ tail: true });
      await control.perform(action, value);
      return control.status();
    },
    restartWithHost: (payload) => restartWithHost(payload),
    openExternal: (/** @type {unknown} */ payload) => {
      const { url } = fields(payload);
      if (typeof url !== "string" || !url || !isHttpUrl(url)) return false;
      if (!canUseLocalFiles() && isClientLocalUrl(url)) return false;
      shell.openExternal(url);
      return true;
    },

    openPath: async (/** @type {unknown} */ payload) => {
      if (!canUseLocalFiles()) return false;
      const { path: targetPath } = fields(payload);
      if (
        typeof targetPath !== "string" ||
        !targetPath ||
        !path.isAbsolute(targetPath)
      ) {
        return false;
      }
      return (await shell.openPath(targetPath)) === "";
    },

    writeClipboardText: (/** @type {unknown} */ payload) => {
      const { text } = fields(payload);
      if (typeof text !== "string") return false;
      clipboard.writeText(text);
      return true;
    },

    writeClipboardImage: async (/** @type {unknown} */ payload) => {
      const { png } = fields(payload);
      if (!isPngBytes(png)) return false;
      try {
        await writePngToClipboard(png);
        return true;
      } catch (error) {
        console.error("Failed to copy image to clipboard:", error);
        return false;
      }
    },

    saveTextFile: async (/** @type {unknown} */ payload) => {
      const { contents, defaultPath, title = "Save file" } = fields(payload);
      if (typeof contents !== "string") return false;
      const options = {
        defaultPath:
          typeof defaultPath === "string" && defaultPath.trim()
            ? defaultPath.trim()
            : undefined,
        title,
      };
      const window = getWindow();
      const result = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return false;
      await files.writeFile(result.filePath, contents);
      return true;
    },

    captureAppScreenshot: async () => {
      const result = await captureAppScreenshot({
        chooseSavePath: chooseScreenshotSavePath,
        copyPng: writePngToClipboard,
        webContents: getWindow()?.webContents,
      });
      if (result.status === "saved" && result.filePath) {
        savedScreenshotPaths.add(result.filePath);
        lastScreenshotDirectory = path.dirname(result.filePath);
      }
      return result;
    },

    showScreenshotInFolder: (/** @type {unknown} */ payload) => {
      const { path: targetPath } = fields(payload);
      if (!savedScreenshotPaths.has(targetPath) || !files.exists(targetPath)) {
        return false;
      }
      shell.showItemInFolder(targetPath);
      return true;
    },

    showNotification: (/** @type {unknown} */ payload) => {
      const { body, chatId, silent, tag, title } = fields(payload);
      if (
        typeof title !== "string" ||
        !title.trim() ||
        !Notification.isSupported()
      ) {
        return false;
      }

      const notification = new Notification({
        body: typeof body === "string" ? body.slice(0, 500) : "",
        silent: silent === true,
        title: title.slice(0, 200),
      });
      const release = () => shownNotifications.delete(notification);
      notification.on("click", () => {
        release();
        const window = getWindow();
        if (!window) return;
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
        if (typeof chatId === "string" && chatId) {
          sendToRenderer(DESKTOP_METHODS.onNotificationClicked.channel, {
            chatId,
            ...(typeof tag === "string" && tag
              ? { tag: tag.slice(0, 200) }
              : {}),
          });
        }
      });
      notification.on("close", release);
      notification.on("failed", release);
      shownNotifications.add(notification);
      notification.show();
      return true;
    },

    setTrayLabels: (/** @type {unknown} */ payload) => {
      trayMode?.setLabels(payload);
    },

    // Window controls (the frameless window on Windows and Linux).
    windowMinimize: () => {
      getWindow()?.minimize();
    },
    windowMaximize: () => {
      const window = getWindow();
      if (window?.isMaximized()) window.unmaximize();
      else window?.maximize();
    },
    windowClose: () => {
      getWindow()?.close();
    },
    windowReload: () => {
      reloadWindow();
    },
    answerConfirmEditorDrafts: (/** @type {unknown} */ payload) => {
      const { requestId, outcome } = fields(payload);
      confirmDrafts?.answer(requestId, outcome);
    },

    pickProjectDirectory: async () => {
      if (!canUseLocalFiles()) return null;
      const window = getWindow();
      if (!window) return null;
      const result = await dialog.showOpenDialog(window, {
        properties: ["openDirectory"],
        title: "Select project folder",
      });
      if (result.canceled || result.filePaths.length === 0) return null;
      return result.filePaths[0] ?? null;
    },

    // Read by the save worker, after every write queued before it: a
    // refreshed renderer sees what the old document saved.
    loadState: () => state.loadWorkspace(),
    saveWorkspaceChanges: (/** @type {unknown} */ changes) =>
      state.saveWorkspaceChanges(changes),

    getThemePreferences: () => themes.get(),
    setThemePreference: (/** @type {unknown} */ payload) => {
      themes.update({ theme: fields(payload).theme });
      paintWindowBackground();
      return true;
    },
    setBaseColor: (/** @type {unknown} */ payload) => {
      themes.update({ baseColor: fields(payload).baseColor });
      paintWindowBackground();
      return true;
    },
    setAccentColor: (/** @type {unknown} */ payload) => {
      themes.update({ accentColor: fields(payload).accentColor });
      return true;
    },

    updateBrowser: (/** @type {unknown} */ payload) => {
      browserSessions.update(payload);
    },
    captureBrowserPage: (/** @type {unknown} */ payload) =>
      browserSessions.capturePage(payload),

    detectEditors: () => (canUseLocalFiles() ? editors.detect() : []),
    openInEditor: (/** @type {unknown} */ payload) => {
      if (!canUseLocalFiles()) return false;
      const { editorId, projectPath } = fields(payload);
      return editors.open({ editorId, projectPath });
    },
  };

  return { handlers, paintWindowBackground };
};

/**
 * Puts each handler on its method's channel: an `invoke` method answers,
 * a `send` method only listens.
 * @param {{ handle: (channel: string, listener: (event: unknown, payload: unknown) => unknown) => void, on: (channel: string, listener: (event: unknown, payload: unknown) => void) => void }} ipcMain
 * @param {Partial<Record<DesktopMethod, (payload: any) => unknown>>} handlers
 * @param {(event: unknown) => boolean} [trusted]
 */
export const registerDesktopHandlers = (
  ipcMain,
  handlers,
  trusted = () => true,
) => {
  for (const [method, handler] of Object.entries(handlers)) {
    const spec = DESKTOP_METHODS[/** @type {DesktopMethod} */ (method)];
    if (!spec || spec.kind === "subscribe" || !handler) {
      throw new Error(`${method} is not a desktop method the renderer calls.`);
    }
    if (spec.kind === "invoke") {
      ipcMain.handle(spec.channel, (event, payload) => {
        if (!trusted(event)) throw new Error("Untrusted desktop request.");
        return handler(payload);
      });
    } else {
      ipcMain.on(spec.channel, (event, payload) => {
        if (trusted(event)) handler(payload);
      });
    }
  }
};
