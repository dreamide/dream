// Sandboxed setup has no desktop bridge. Only a submitted value crosses IPC.

import path from "node:path";
import { BrowserWindow, dialog, ipcMain } from "electron";
import { nextChoice } from "./external-host.js";

function prompt({ label, detail, value = "", secret = false, notice = "" }) {
  const window = new BrowserWindow({
    title: "Dream Host",
    width: 480,
    height: secret ? (notice ? 424 : 372) : 230,
    useContentSize: true,
    resizable: true,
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
  const html = `<!doctype html><html lang="en"><meta charset="utf-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'">
    <style>
      :root{color-scheme:light dark}
      body{margin:24px;font:14px/1.45 system-ui;overflow-wrap:anywhere}
      label{font-weight:600;font-size:18px}
      p{margin:12px 0}
      code{display:block;margin-top:4px;padding:6px 10px;background:#8882;border-radius:5px;font-size:13px;user-select:all}
      [role=alert]{border-left:3px solid #d99017;padding-left:12px}
      input,button{border:1px solid #8888;border-radius:6px;padding:8px 12px;font:inherit}
      input{width:100%;box-sizing:border-box;margin-top:4px}
      button{float:right;margin:16px 0 0 8px;cursor:pointer}
      button[type=submit]{background:#2563eb;color:white;border-color:transparent}
    </style>
    <form>
      <label for="entry">${escapeHtml(label)}</label>
      ${notice ? `<p role="alert">${escapeHtml(notice)}</p>` : ""}
      <p>${escapeHtml(detail)}</p>
      ${
        secret
          ? `<p>Standard access<code>dream-host pair</code></p>
        <p>Host administration, including CLI updates<code>dream-host pair --scopes view,operate,manage</code></p>`
          : ""
      }
      <input id="entry" required type="${secret ? "password" : "url"}" autocomplete="off" autofocus value="${escapeHtml(value)}">
      <button type="submit">${secret ? "Connect" : "Save and restart"}</button>
      <button type="button">Cancel</button>
    </form></html>`;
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

export const requestCode = (origin, notice) =>
  prompt({
    label: "One-time device code",
    detail: `Run one command on the Host serving ${origin} and enter the code below.`,
    notice,
    secret: true,
  });

export async function recoverHost(profile, error, choice, relaunch, needsCode) {
  for (;;) {
    const { response } = await dialog.showMessageBox({
      type: "warning",
      message: `Cannot connect to ${choice.origin}`,
      detail: error.message,
      buttons: [
        needsCode ? "Enter pairing code" : "Retry",
        "Change address",
        "Use Local and restart",
        "Quit",
      ],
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
        if (next === choice) return true;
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
