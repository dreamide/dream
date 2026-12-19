// Shared desktop app paths used by both the IDE (electron/main.js) and
// Dream Host Manager (electron/entry.js).
import path from "node:path";

export const APP_USER_DATA_DIR_NAME = "dreamide";

/**
 * @param {{
 *   app: { isPackaged: boolean, getPath: (name: "appData") => string },
 *   rootDir: string,
 *   platform?: NodeJS.Platform,
 *   resourcesPath?: string,
 * }} options
 */
export function resolveDesktopAppPaths({
  app,
  rootDir,
  platform = process.platform,
  resourcesPath = process.resourcesPath,
}) {
  const iconFileName = platform === "win32" ? "icon.ico" : "icon.png";
  return {
    clientDirectory: path.join(rootDir, "dist"),
    dataDirectory: path.join(app.getPath("appData"), APP_USER_DATA_DIR_NAME),
    icon: app.isPackaged
      ? path.join(resourcesPath, iconFileName)
      : path.join(rootDir, "public", iconFileName),
  };
}
