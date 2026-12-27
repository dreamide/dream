// Sandboxed setup has no desktop bridge. Only a submitted value crosses IPC.

import path from "node:path";
import { BrowserWindow, dialog, ipcMain } from "electron";
import { nextChoice } from "./external-host.js";

function prompt({ label, detail, value = "", secret = false }) {
  const window = new BrowserWindow({
    title: "Dream Host",
    width: 480,
    height: 290,
    resizable: false,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(import.meta.dirname, "host-setup-preload.cjs"),
    },
  });
  const escapeHtml = (text) =>
    text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll('"', "&quot;");
  const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'"><style>:root{color-scheme:light dark}body{margin:24px;font:14px system-ui}label{font-weight:600;font-size:16px}p{overflow-wrap:anywhere}input,button{padding:8px;font:inherit}input{width:100%;box-sizing:border-box}button{float:right;margin:16px 0 0 8px}</style><form><label for="entry">${escapeHtml(label)}</label><p>${escapeHtml(detail)}</p><input id="entry" required type="${secret ? "password" : "url"}" autocomplete="off" autofocus value="${escapeHtml(value)}"><button>${secret ? "Connect" : "Save and restart"}</button><button type="button">Cancel</button></form></html>`;
  return new Promise((resolve, reject) => {
    const submit = (event, value) => {
      if (event.sender !== window.webContents) return;
      resolve(value);
      window.destroy();
    };
    ipcMain.on("setup:submit", submit);
    window.once("closed", () => {
      ipcMain.off("setup:submit", submit);
      resolve(null);
    });
    window.once("ready-to-show", () => window.show());
    window
      .loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
      .catch((error) => {
        reject(error);
        window.destroy();
      });
  });
}

export const requestCode = (origin) =>
  prompt({
    label: "One-time device code",
    detail: `Run dream-host pair on the Host serving ${origin} and enter its code here.`,
    secret: true,
  });

export async function recoverHost(profile, error, choice, relaunch) {
  for (;;) {
    const { response } = await dialog.showMessageBox({
      type: "warning",
      message: `Cannot connect to ${choice.origin}`,
      detail: error.message,
      buttons: ["Retry", "Change address…", "Use Local and restart", "Quit"],
      cancelId: 3,
    });
    if (response === 0) return true;
    if (response === 3) return false;
    let next = { kind: "local" };
    if (response === 1) {
      const origin = await prompt({
        label: "External Host",
        detail: "Enter an HTTPS origin without a path.",
        value: choice.origin,
      });
      if (!origin) continue;
      try {
        next = nextChoice(choice, { kind: "external", origin });
      } catch (cause) {
        error = cause;
        continue;
      }
    }
    profile.save(next);
    relaunch();
    return false;
  }
}
