// One active request across close, quit, reload and navigation. Silence
// from a live renderer never authorizes discarding its drafts.
export function createDraftConfirmation({ send, onTimeout }) {
  let sequence = 0;
  let pending = null;
  const answer = (id, outcome) => {
    if (!pending || pending.id !== id) return;
    if (outcome === "pending") pending.acknowledge();
    else if (outcome === "saving" || outcome === "save-failed")
      pending.watch(outcome);
    else pending.finish(outcome === true);
  };

  const confirm = (win, { developmentReload = false } = {}) => {
    if (pending) return Promise.resolve(false);
    return new Promise((resolve) => {
      const id = ++sequence;
      const { webContents } = win;
      let controller;
      let timer;
      const acknowledge = () => {
        clearTimeout(timer);
        controller?.abort();
      };
      const navigating = ({ isMainFrame, isSameDocument }) => {
        if (isMainFrame && !isSameDocument) finish(false);
      };
      const gone = () => finish(true);
      const finish = (approved) => {
        if (pending?.id !== id) return;
        pending = null;
        acknowledge();
        win.off("closed", gone);
        webContents.off("did-start-navigation", navigating);
        webContents.off("render-process-gone", gone);
        resolve(approved);
      };
      const watch = (phase) => {
        acknowledge();
        controller = new AbortController();
        const { signal } = controller;
        const delay =
          phase === "save-failed" ? 0 : phase === "saving" ? 10000 : 2000;
        timer = setTimeout(async () => {
          // A busy editor may have drafts. Skip the automatic reload quietly.
          if (developmentReload && phase === "checking") return finish(false);
          try {
            const discard = await onTimeout(win, signal, phase);
            if (!signal.aborted) finish(discard === true);
          } catch {
            if (!signal.aborted) finish(false);
          }
        }, delay);
      };
      pending = { id, finish, acknowledge, watch };
      watch("checking");
      win.once("closed", gone);
      webContents.on("did-start-navigation", navigating);
      webContents.once("render-process-gone", gone);
      try {
        send(id, developmentReload);
      } catch (error) {
        console.error("Unable to check editor drafts", error);
        finish(false);
      }
    });
  };
  return { answer, confirm };
}
