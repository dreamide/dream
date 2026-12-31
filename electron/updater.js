import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { desktopChannel } from "@dream/desktop-shared/desktop-channels.js";
import electronUpdater from "electron-updater";

const require = createRequire(import.meta.url);
const updaterRequire = createRequire(require.resolve("electron-updater"));
const updaterSemver = updaterRequire("semver");
const packageJson = require("../package.json");

const UPDATE_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const INITIAL_UPDATE_CHECK_DELAY_MS = 5000;
const ANONYMOUS_STAGING_USER_ID = "00000000-0000-4000-8000-000000000000";

function nowIsoString() {
  return new Date().toISOString();
}

function getUpdateVersion(info) {
  return typeof info?.version === "string" && info.version.trim()
    ? info.version.trim()
    : null;
}

function getUpdateReleaseDate(info) {
  return typeof info?.releaseDate === "string" && info.releaseDate.trim()
    ? info.releaseDate.trim()
    : null;
}

function getErrorMessage(error) {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }

  return "Update check failed.";
}

function getGithubPublishConfig() {
  const publish = packageJson.build?.publish;
  const entries = Array.isArray(publish) ? publish : publish ? [publish] : [];
  const github = entries.find((entry) => entry?.provider === "github");

  if (!github?.owner || !github?.repo) {
    throw new Error(
      'package.json build.publish must include a GitHub entry with "owner" and "repo".',
    );
  }

  return { owner: github.owner, repo: github.repo };
}

function getDevUpdateCurrentVersion() {
  const version = process.env.DREAM_DEV_UPDATE_CURRENT_VERSION?.trim();
  if (!version) {
    return null;
  }

  const parsed = updaterSemver.parse(version);
  if (!parsed) {
    console.warn(
      `[updater] Ignoring invalid DREAM_DEV_UPDATE_CURRENT_VERSION: ${version}`,
    );
    return null;
  }

  return parsed;
}

function applyDevUpdateCurrentVersion(app, devCurrentVersion) {
  if (!devCurrentVersion || typeof app.setVersion !== "function") {
    return;
  }

  app.setVersion(devCurrentVersion.format());
}

function writeDevUpdateConfig(app, { owner, repo }) {
  const configDir = path.join(app.getPath("userData"), "updater-dev");
  const configPath = path.join(configDir, "dev-app-update.yml");
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    configPath,
    `provider: github
owner: ${JSON.stringify(owner)}
repo: ${JSON.stringify(repo)}
updaterCacheDirName: dream-updater
`,
    "utf8",
  );

  return configPath;
}

function removeHeader(headers, headerName) {
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() === headerName) {
      delete headers[key];
    }
  }
}

function disableUpdateStagingIdentifier(autoUpdater) {
  autoUpdater.stagingUserIdPromise = {
    get value() {
      return Promise.resolve(ANONYMOUS_STAGING_USER_ID);
    },
  };
  autoUpdater.isUserWithinRollout = () => true;

  const computeFinalHeaders =
    autoUpdater.computeFinalHeaders?.bind(autoUpdater);
  if (typeof computeFinalHeaders !== "function") {
    return;
  }

  autoUpdater.computeFinalHeaders = (headers = {}) => {
    const finalHeaders = computeFinalHeaders(headers);
    removeHeader(finalHeaders, "x-user-staging-id");
    return finalHeaders;
  };
}

export function initializeAutoUpdater({
  app,
  getMainWindow,
  ipcMain,
  isDevelopment,
  quitForUpdate,
}) {
  const devUpdatesEnabled =
    isDevelopment && process.env.DREAM_ENABLE_DEV_UPDATES === "1";
  const devCurrentVersion = devUpdatesEnabled
    ? getDevUpdateCurrentVersion()
    : null;
  // Packaged builds read the GitHub publish config from resources/app-update.yml
  // (written by scripts/prune-packaged-app.cjs); dev update checks use the same
  // owner/repo from package.json build.publish.
  const updatesEnabled =
    (app.isPackaged && !isDevelopment) || devUpdatesEnabled;
  let checkInFlight = null;
  let initialUpdateCheckTimer = null;
  let updateCheckTimer = null;
  let status = {
    currentVersion: devCurrentVersion?.format() ?? app.getVersion(),
    enabled: updatesEnabled,
    error: null,
    manual: false,
    progress: null,
    releaseDate: null,
    showDetailedStatus: devUpdatesEnabled,
    state: updatesEnabled ? "idle" : "disabled",
    updatedAt: nowIsoString(),
    updateVersion: null,
  };

  const emitStatus = (patch) => {
    status = {
      ...status,
      ...patch,
      updatedAt: nowIsoString(),
    };

    const mainWindow = getMainWindow();
    if (!mainWindow || mainWindow.isDestroyed()) {
      return;
    }

    mainWindow.webContents.send(desktopChannel("onUpdateStatus"), status);
  };

  const checkForUpdates = async ({ manual = false } = {}) => {
    if (!updatesEnabled) {
      emitStatus({
        error: null,
        manual,
        progress: null,
        state: "disabled",
      });
      return status;
    }

    if (checkInFlight) {
      await checkInFlight;
      return status;
    }

    emitStatus({ error: null, manual, state: "checking" });

    checkInFlight = autoUpdater
      .checkForUpdates()
      .then(async (result) => {
        await result?.downloadPromise?.catch((error) => {
          emitStatus({
            error: getErrorMessage(error),
            manual,
            progress: null,
            state: "error",
          });
        });
      })
      .catch((error) => {
        emitStatus({
          error: getErrorMessage(error),
          manual,
          progress: null,
          state: "error",
        });
      })
      .finally(() => {
        checkInFlight = null;
      });

    await checkInFlight;
    return status;
  };

  ipcMain.handle(desktopChannel("getUpdateStatus"), () => status);
  ipcMain.handle(desktopChannel("checkForUpdates"), () =>
    checkForUpdates({ manual: true }),
  );
  ipcMain.handle(desktopChannel("installUpdate"), () => {
    if (status.state !== "downloaded") {
      return false;
    }

    const install = () => autoUpdater.quitAndInstall(false, true);
    // The Windows installer starts at once and ends whatever still runs from
    // the install folder, so Dream closes first.
    if (process.platform === "win32") return quitForUpdate(install);
    setImmediate(install);
    return true;
  });

  if (!updatesEnabled) {
    return {
      stop: () => {},
    };
  }

  if (devUpdatesEnabled) {
    applyDevUpdateCurrentVersion(app, devCurrentVersion);
  }

  const { autoUpdater } = electronUpdater;
  disableUpdateStagingIdentifier(autoUpdater);

  if (devUpdatesEnabled) {
    const githubConfig = getGithubPublishConfig();
    autoUpdater.updateConfigPath = writeDevUpdateConfig(app, githubConfig);
    autoUpdater.forceDevUpdateConfig = true;
    autoUpdater.setFeedURL({ provider: "github", ...githubConfig });
    if (devCurrentVersion) {
      autoUpdater.currentVersion = devCurrentVersion;
      // The GitHub provider only treats "alpha" and "beta" prerelease ids as
      // update channels, so prerelease tags should look like v1.2.3-beta.1.
      autoUpdater.allowPrerelease =
        updaterSemver.prerelease(devCurrentVersion) !== null;
    }
    console.info(
      `[updater] Dev update checks enabled${
        devCurrentVersion ? ` as version ${devCurrentVersion.format()}` : ""
      }.`,
    );
  }

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.disableWebInstaller = true;
  autoUpdater.disableDifferentialDownload = true;
  autoUpdater.logger = {
    debug: (...args) => console.debug("[updater]", ...args),
    error: (...args) => console.error("[updater]", ...args),
    info: (...args) => console.info("[updater]", ...args),
    warn: (...args) => console.warn("[updater]", ...args),
  };

  autoUpdater.on("update-available", (info) => {
    emitStatus({
      error: null,
      progress: null,
      releaseDate: getUpdateReleaseDate(info),
      state: "available",
      updateVersion: getUpdateVersion(info),
    });
  });

  autoUpdater.on("update-not-available", (info) => {
    emitStatus({
      error: null,
      progress: null,
      releaseDate: getUpdateReleaseDate(info),
      state: "not-available",
      updateVersion: getUpdateVersion(info),
    });
  });

  autoUpdater.on("download-progress", (progress) => {
    emitStatus({
      error: null,
      progress: {
        bytesPerSecond: progress.bytesPerSecond,
        percent: progress.percent,
        total: progress.total,
        transferred: progress.transferred,
      },
      state: "downloading",
    });
  });

  autoUpdater.on("update-downloaded", (info) => {
    emitStatus({
      error: null,
      progress: null,
      releaseDate: getUpdateReleaseDate(info),
      state: "downloaded",
      updateVersion: getUpdateVersion(info),
    });
  });

  autoUpdater.on("error", (error) => {
    emitStatus({
      error: getErrorMessage(error),
      progress: null,
      state: "error",
    });
  });

  initialUpdateCheckTimer = setTimeout(() => {
    void checkForUpdates();
  }, INITIAL_UPDATE_CHECK_DELAY_MS);

  updateCheckTimer = setInterval(() => {
    void checkForUpdates();
  }, UPDATE_CHECK_INTERVAL_MS);

  return {
    stop: () => {
      if (initialUpdateCheckTimer !== null) {
        clearTimeout(initialUpdateCheckTimer);
        initialUpdateCheckTimer = null;
      }

      if (updateCheckTimer !== null) {
        clearInterval(updateCheckTimer);
        updateCheckTimer = null;
      }
    },
  };
}
