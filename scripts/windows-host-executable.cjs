const { copyFile, rename, rm } = require("node:fs/promises");
const path = require("node:path");

// Keep Electron's DLLs, resources and ASAR support beside the host. Windows
// shows FileDescription in Task Manager and the image name in Details.
exports.prepareWindowsHost = async function prepareWindowsHost(executable) {
  const { editWindowsResources } = require(
    require.resolve("app-builder-lib/out/util/resEdit", {
      paths: [require.resolve("electron-builder")],
    }),
  );
  const { version } = require("../package.json");
  const host = path.join(path.dirname(executable), "dream-host.exe");
  const temp = `${host}.${process.pid}.tmp`;
  try {
    await copyFile(executable, temp);
    await editWindowsResources({
      file: temp,
      fileVersion: version,
      productVersion: version,
      iconPath: path.resolve(__dirname, "../public/icon.ico"),
      versionStrings: {
        FileDescription: "Dream Host",
        InternalName: "dream-host",
        OriginalFilename: "dream-host.exe",
        ProductName: "Dream Host",
      },
    });
    await rename(temp, host);
  } finally {
    await rm(temp, { force: true });
  }
};
