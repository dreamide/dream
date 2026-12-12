// @ts-check
// Keeping the desktop up in the tray while remote access is turned on.
// Closing the window asks the home host whether remote access is enabled.
// If it is, the window is put away (hidden, or minimized on Linux, where a
// tray icon may never appear) with a tray icon to open it again or quit, so
// the desktop, and the home host it started, keep running. Otherwise, or
// when the host cannot say, the window closes as before. Quit quits as it
// always does (a home host the desktop started stops with it; one the user
// started is left running).
//
// The renderer gives the tray its words in the user's language
// (`setTrayLabels`).
import { API_SESSION_TOKEN_HEADER } from "@dream/host";

/**
 * @typedef {{ open: string, quit: string, tooltip: string }} TrayLabels
 * @typedef {{ isDestroyed: () => boolean, close: () => void,
 *   show: () => void, focus: () => void, isMinimized: () => boolean,
 *   restore: () => void }} TrayWindow
 * @typedef {{ setToolTip: (text: string) => void,
 *   setContextMenu: (menu: unknown) => void,
 *   on: (event: string, listener: () => void) => void,
 *   destroy: () => void }} TrayIcon
 */

/** The words the tray uses until the renderer sends its own. */
const DEFAULT_LABELS = Object.freeze({
  open: "Open Dream",
  quit: "Quit Dream",
  tooltip: "Dream is running in the background",
});

/**
 * Whether the home host has remote access turned on, so closing the desktop
 * window should keep the host reachable from the tray.
 * @param {{ url: string, token: string, fetch?: typeof fetch,
 *   timeoutMs?: number }} options
 */
export async function homeHostKeepsRemoteAccess({
  url,
  token,
  fetch: request = fetch,
  timeoutMs = 3000,
}) {
  try {
    const response = await request(url, {
      body: "{}",
      headers: {
        "content-type": "application/json",
        [API_SESSION_TOKEN_HEADER]: token,
      },
      method: "POST",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;
    const status = await response.json();
    return status?.enabled === true;
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   createTray: () => TrayIcon,
 *   buildMenu: (items: { label: string, click: () => void }[]) => unknown,
 *   getWindow: () => TrayWindow | null,
 *   shouldKeepInTray: () => Promise<boolean>,
 *   putAway: (window: TrayWindow) => void,
 *   quit: () => void,
 * }} deps
 *   `shouldKeepInTray`: asked on each close. `putAway`: hides the window, or
 *   minimizes it where a tray icon may not show.
 */
export function createTrayMode({
  createTray,
  buildMenu,
  getWindow,
  shouldKeepInTray,
  putAway,
  quit,
}) {
  let quitting = false;
  let asking = false;
  /**
   * The window let through to close, having been asked about already.
   * @type {TrayWindow | null}
   */
  let closing = null;
  /** @type {TrayLabels} */
  let labels = DEFAULT_LABELS;
  /** @type {TrayIcon | null} */
  let tray = null;

  const removeTray = () => {
    tray?.destroy();
    tray = null;
  };

  const showWindow = () => {
    const window = getWindow();
    removeTray();
    if (!window || window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };

  const refreshMenu = () => {
    if (!tray) return;
    tray.setToolTip(labels.tooltip);
    tray.setContextMenu(
      buildMenu([
        { click: showWindow, label: labels.open },
        { click: quit, label: labels.quit },
      ]),
    );
  };

  /** Whether there is a tray icon to bring the window back from. */
  const addTray = () => {
    if (tray) return true;
    try {
      tray = createTray();
    } catch (error) {
      console.warn("[tray] Unable to add the tray icon.", error);
      return false;
    }
    tray.on("click", showWindow);
    tray.on("double-click", showWindow);
    refreshMenu();
    return true;
  };

  return {
    /**
     * The tray's words, in the user's language.
     * @param {unknown} payload
     */
    setLabels(payload) {
      const given =
        payload && typeof payload === "object"
          ? /** @type {Record<string, unknown>} */ (payload)
          : {};
      const text = (
        /** @type {unknown} */ item,
        /** @type {string} */ fallback,
      ) =>
        typeof item === "string" && item.trim() ? item.slice(0, 200) : fallback;
      labels = {
        open: text(given.open, DEFAULT_LABELS.open),
        quit: text(given.quit, DEFAULT_LABELS.quit),
        tooltip: text(given.tooltip, DEFAULT_LABELS.tooltip),
      };
      refreshMenu();
    },

    /**
     * The window's `close`: held while the home host is asked, then put
     * away to the tray if it should stay running, or closed.
     * @param {{ preventDefault: () => void }} event
     */
    handleClose(event) {
      const window = getWindow();
      if (quitting || !window || window.isDestroyed()) return;
      if (closing === window) {
        // The renderer may still cancel this close for unsaved drafts.
        closing = null;
        return;
      }
      event.preventDefault();
      if (asking) return;
      asking = true;
      void shouldKeepInTray()
        .catch(() => false)
        .then((keep) => {
          asking = false;
          if (quitting || window.isDestroyed() || getWindow() !== window)
            return;
          if (keep && addTray()) {
            putAway(window);
            return;
          }
          closing = window;
          window.close();
        });
    },

    /** The app is quitting: the window closes for real. */
    markQuitting() {
      quitting = true;
      removeTray();
    },

    /** Whether the window is put away in the tray now. */
    inTray: () => tray !== null,

    /** Shows the window again and removes the tray icon. */
    showWindow,
  };
}
