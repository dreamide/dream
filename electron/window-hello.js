import { WebContentsView } from "electron";
import { getHelloUrl, isHelloDisabled } from "./hello.js";

export function attachHelloView(mainWindow, currentVersion, installId) {
  if (isHelloDisabled()) return;
  const view = new WebContentsView({
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  let helloTimer = null;
  const disposeHelloView = () => {
    mainWindow.off("closed", disposeHelloView);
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
  };
  mainWindow.once("closed", disposeHelloView);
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
        currentVersion,
        installId,
      }),
    )
    .catch(disposeHelloView);
}
