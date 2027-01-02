// The renderer has already saved or the user explicitly chose to discard.
// Allow time for the writer to drain and for a detached Host to stop, but
// don't let a stuck cleanup keep the profile locked or strand an update.
async function waitForCleanup(work) {
  const timeout = Promise.withResolvers();
  const timer = setTimeout(
    () => timeout.reject(new Error("Shutdown timed out")),
    20_000,
  );
  try {
    await Promise.race([work, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

// Window close is reversible until the renderer approves. App quit also
// waits for durable workspace writes before letting Electron close windows.
export function createDesktopLifecycle({
  app,
  relaunch = () => app.relaunch(),
  confirmEditorDrafts,
  currentHostMode,
  trayMode,
  stopUpdates,
  stopHostForUpdate,
  launch,
}) {
  // Electron does not wait for async "before-quit" listeners, so we must
  // preventDefault, finish cleanup (including flushing any state save still
  // queued in the worker), and then re-trigger quit ourselves. Without this,
  // the final renderer-side persist could be lost on exit.
  let quitCleanupDone = false;
  let quitting = false;
  let next = null;
  /** @type {{ install: () => void | Promise<void>, settle: (approved: boolean) => void } | null} */
  let update = null;

  async function quit() {
    let approved = false;
    try {
      approved = await confirmEditorDrafts();
    } catch (error) {
      console.error("Could not confirm editor drafts:", error);
    }
    if (!approved) {
      next = null;
      quitting = false;
      update?.settle(false);
      update = null;
      return;
    }

    update?.settle(true);
    try {
      trayMode.markQuitting();
      stopUpdates();
      await waitForCleanup(launch.quit(next));
      if (next) relaunch();
    } catch (error) {
      console.error("Error during quit cleanup:", error);
    }

    if (update) {
      // Only Windows uses this handoff. Its installer can close remaining
      // processes in the install directory if graceful shutdown failed.
      try {
        await waitForCleanup(stopHostForUpdate?.());
      } catch (error) {
        console.error("Could not stop the host before updating:", error);
      }
      try {
        await waitForCleanup(update.install());
      } catch (error) {
        console.error("Could not install the update:", error);
      }
    }

    quitCleanupDone = true;
    // A window can still veto Electron's final quit after teardown.
    const fallback = setTimeout(() => app.exit(1), 5_000);
    fallback.unref();
    app.once("quit", () => clearTimeout(fallback));
    app.quit();
  }

  app.on("before-quit", (event) => {
    if (quitCleanupDone) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void quit();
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
     * @param {() => void | Promise<void>} install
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
        if (quitting) return event.preventDefault();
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
