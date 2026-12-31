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
  /** @type {{ install: () => Promise<void>, settle: (approved: boolean) => void } | null} */
  let update = null;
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
        update?.settle(false);
        update = null;
        return;
      }
      update?.settle(true);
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
        .then(() => update?.install())
        .catch((error) => {
          console.error("Could not install the update:", error);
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
    /**
     * Quits, running `install` once everything is saved and closed. Resolves
     * with false, and Dream stays open, when the user keeps their drafts.
     * @param {() => Promise<void>} install
     * @returns {Promise<boolean>}
     */
    quitForUpdate(install) {
      if (quitting || next || update) return Promise.resolve(false);
      return new Promise((settle) => {
        update = { install, settle };
        app.quit();
      });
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
