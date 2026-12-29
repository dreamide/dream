// Window close is reversible until the renderer approves. App quit also
// waits for durable workspace writes before letting Electron close windows.
export function createDesktopLifecycle({
  app,
  relaunch = () => app.relaunch(),
  confirmEditorDrafts,
  currentHostMode,
  trayMode,
  stopUpdates,
  launch,
}) {
  // Electron does not wait for async "before-quit" listeners, so we must
  // preventDefault, finish cleanup (including flushing any state save still
  // queued in the worker), and then re-trigger quit ourselves. Without this,
  // the final renderer-side persist could be lost on exit.
  let quitCleanupDone = false;
  let quitting = false;
  let next = null;
  app.on("before-quit", (event) => {
    if (quitCleanupDone) {
      return;
    }
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void confirmEditorDrafts().then((approved) => {
      if (!approved) {
        next = null;
        quitting = false;
        return;
      }
      trayMode.markQuitting();

      stopUpdates();

      // The host, the connections, the renderer server, the save queue's
      // flush, the database, then the workspace lock (desktop-launch.js).
      Promise.resolve()
        .then(() => launch.quit(next))
        .then(() => {
          if (next) relaunch();
        })
        .catch((error) => {
          console.error("Error during quit cleanup:", error);
        })
        .finally(() => {
          quitCleanupDone = true;
          app.quit();
        });
    });
  });

  return {
    restart(choice) {
      if (quitting || next) return;
      next = choice;
      app.quit();
    },
    watchWindow(mainWindow) {
      // Only an in-process host needs the IDE to stay alive for sharing.
      let closeApproved = false;
      mainWindow.on("close", (event) => {
        if (closeApproved || quitCleanupDone) return;
        if (currentHostMode() === "in-process") trayMode.handleClose(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        const win = mainWindow;
        void confirmEditorDrafts().then((approved) => {
          if (!approved || !win || win.isDestroyed()) return;
          closeApproved = true;
          win.close();
        });
      });
    },
  };
}
