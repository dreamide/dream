// `window.dream`: the desktop methods of @dream/desktop-shared/desktop-channels.js over
// Electron IPC, plus what the page needs before it runs (its API session
// token, and the theme preferences, applied before the first paint).

import {
  createDesktopMethods,
  DESKTOP_SYNC_CHANNELS,
  desktopChannel,
  HOST_VIEW_EVENTS,
} from "@dream/desktop-shared/desktop-channels.js";
import {
  applyAccentColor,
  applyBaseColor,
  applyResolvedTheme,
  normalizeThemePreferences,
  resolveTheme,
} from "@dream/desktop-shared/theme-preferences.js";
import { contextBridge, ipcRenderer } from "electron";

if (!process.isMainFrame) throw new Error("Dream requires the main frame.");

for (const name of Object.values(HOST_VIEW_EVENTS)) {
  ipcRenderer.on(name, () => window.dispatchEvent(new Event(name)));
}

const apiSessionToken = ipcRenderer.sendSync(
  DESKTOP_SYNC_CHANNELS.apiSessionToken,
);
if (!apiSessionToken) {
  throw new Error("Missing API session token from Electron main process.");
}

const getMainThemePreferences = () => {
  try {
    // Read on every load: BrowserWindow arguments retain the original theme
    // after a reload, even when the saved preferences have since changed.
    return ipcRenderer.sendSync(DESKTOP_SYNC_CHANNELS.initialThemePreferences);
  } catch {
    return null;
  }
};

// What the page itself last stored (lib/ui-store.ts, next-themes).
const getBrowserThemePreferences = () => {
  try {
    const rawUiPreferences = window.localStorage?.getItem(
      "dream-ui-preferences",
    );
    const uiPreferences = rawUiPreferences ? JSON.parse(rawUiPreferences) : {};

    return {
      accentColor: uiPreferences?.accentColor,
      baseColor: uiPreferences?.baseColor,
      theme: window.localStorage?.getItem("dream-theme"),
    };
  } catch {
    return null;
  }
};

const initialThemePreferences = normalizeThemePreferences(
  getMainThemePreferences() ?? getBrowserThemePreferences(),
);

const applyInitialThemePreferences = () => {
  const root =
    typeof document === "undefined" ? null : document.documentElement;
  if (!root) {
    return;
  }

  applyResolvedTheme(
    root,
    resolveTheme(
      initialThemePreferences.theme,
      window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false,
    ),
  );
  applyBaseColor(root, initialThemePreferences.baseColor);
  applyAccentColor(root, initialThemePreferences.accentColor);
};

if (typeof document !== "undefined" && document.documentElement) {
  applyInitialThemePreferences();
} else {
  window.addEventListener("DOMContentLoaded", applyInitialThemePreferences, {
    once: true,
  });
}

// A broken build can leave Vite running before React ever mounts DraftGuard.
// Only this fresh document is known to have no editor drafts. Once the guard
// subscribes, never take over again, even if hot updates unmount it.
const draftChannel = desktopChannel("onConfirmEditorDrafts");
const allowEarlyReload = (_event, { requestId, developmentReload }) => {
  if (developmentReload) {
    ipcRenderer.send(desktopChannel("answerConfirmEditorDrafts"), {
      requestId,
      outcome: true,
    });
  }
};
ipcRenderer.on(draftChannel, allowEarlyReload);

contextBridge.exposeInMainWorld("dream", {
  isElectron: true,
  isolatedHtml: process.argv.includes("--dream-isolated-html"),
  apiSessionToken,
  externalOrigin: ipcRenderer.sendSync(DESKTOP_SYNC_CHANNELS.externalOrigin),
  hostMode: ipcRenderer.sendSync(DESKTOP_SYNC_CHANNELS.hostMode),
  initialThemePreferences,
  ...createDesktopMethods({
    invoke: (channel, payload) =>
      payload === undefined
        ? ipcRenderer.invoke(channel)
        : ipcRenderer.invoke(channel, payload),
    send: (channel, payload) => ipcRenderer.send(channel, payload),
    subscribe: (channel, listener) => {
      if (channel === draftChannel)
        ipcRenderer.removeListener(draftChannel, allowEarlyReload);
      /** @type {(event: unknown, payload: unknown) => void} */
      const subscription = (_event, payload) => {
        listener(payload);
      };
      ipcRenderer.on(channel, subscription);
      return () => {
        ipcRenderer.removeListener(channel, subscription);
      };
    },
  }),
});
