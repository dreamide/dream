import { toggleWebContentsDevToolsDetached } from "./app-menu.js";
import { isAppScreenshotShortcut } from "./app-screenshot.js";
import { getReloadShortcutOptions } from "./renderer-unload-guard.js";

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

// True for the main renderer and for <webview> guests embedded in it (the
// browser panel), so the shortcut works wherever focus is inside the app.
function belongsToMainWindow(contents, mainWindow) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return false;
  }

  const mainContentsId = mainWindow.webContents.id;
  return (
    contents.id === mainContentsId ||
    contents.hostWebContents?.id === mainContentsId
  );
}

export function configureDetachedDevToolsShortcuts({
  app,
  getWindow,
  requestAppScreenshot,
  reloadMainWindow,
}) {
  app.on("web-contents-created", (_event, contents) => {
    contents.on("before-input-event", (event, input) => {
      if (isDevToolsShortcut(input)) {
        event.preventDefault();
        toggleWebContentsDevToolsDetached(contents);
        return;
      }

      const mainWindow = getWindow();
      if (
        isAppScreenshotShortcut(input) &&
        belongsToMainWindow(contents, mainWindow)
      ) {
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
