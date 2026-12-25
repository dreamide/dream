// One active request across close, quit, reload and navigation. Silence
// from a live renderer never authorizes discarding its drafts.
export function createDraftConfirmation({ send, onTimeout }) {
  let sequence = 0;
  let pending = null;
  const answer = (id, outcome) => {
    if (!pending || pending.id !== id) return;
    if (outcome === "pending") pending.acknowledge();
    else pending.finish(outcome === true);
  };

  const confirm = (win) => {
    if (pending) return Promise.resolve(false);
    return new Promise((resolve) => {
      const id = ++sequence;
      const { webContents } = win;
      const controller = new AbortController();
      const acknowledge = () => {
        clearTimeout(timer);
        controller.abort();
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
      const timer = setTimeout(async () => {
        try {
          const discard = await onTimeout(win, controller.signal);
          if (!controller.signal.aborted) finish(discard === true);
        } catch {
          if (!controller.signal.aborted) finish(false);
        }
      }, 2000);
      pending = { id, finish, acknowledge };
      win.once("closed", gone);
      webContents.on("did-start-navigation", navigating);
      webContents.once("render-process-gone", gone);
      try {
        send(id);
      } catch (error) {
        console.error("Unable to check editor drafts", error);
        finish(false);
      }
    });
  };
  return { answer, confirm };
}
