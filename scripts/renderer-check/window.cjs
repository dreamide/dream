const { app, BrowserWindow } = require("electron");
const [, , page, profile] = process.argv;
app.setPath("userData", profile);
app.dock?.hide();

async function check() {
  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    // The smallest window the app allows (electron/main.js).
    width: 1180,
    height: 720,
    webPreferences: {
      partition: "renderer-check",
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.session.webRequest.onBeforeRequest(
    { urls: ["http://*/*", "https://*/*", "ws://*/*", "wss://*/*"] },
    (_details, done) => done({ cancel: true }),
  );
  win.webContents.on("console-message", (event) => {
    if (event.level === "error") console.error(event.message);
  });
  win.webContents.on("render-process-gone", (_event, details) => {
    console.error("Renderer stopped", details.reason);
    app.exit(1);
  });
  await win.loadFile(page);
  await win.webContents.executeJavaScript("window.checkRenderer()");
  console.log(
    "Worktree diffs, approvals, write previews, skill selection, element inspection, shell and provider settings, panel sizing, bot files, schedules, image collections and pull retries passed in both themes.",
  );
}
check()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
