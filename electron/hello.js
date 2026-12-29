import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const updaterRequire = createRequire(require.resolve("electron-updater"));
const updaterSemver = updaterRequire("semver");

const HELLO_URL = "https://dream.umami.is/hello";

/**
 * Whether the launch ping is turned off by the cross-tool `DO_NOT_TRACK`
 * convention (https://consoledonottrack.com): any value other than empty, `0`
 * or `false`.
 */
export function isHelloDisabled(env = process.env) {
  const doNotTrack = String(env.DO_NOT_TRACK ?? "")
    .trim()
    .toLowerCase();
  return doNotTrack !== "" && doNotTrack !== "0" && doNotTrack !== "false";
}

function getVersionChannel(version) {
  const parsed = updaterSemver.parse(version);
  const prerelease = parsed ? updaterSemver.prerelease(parsed) : null;
  if (!prerelease?.length) {
    return "stable";
  }

  return String(prerelease[0] ?? "prerelease");
}

export function getHelloUrl({
  arch = process.arch,
  currentVersion,
  installId,
  platform = process.platform,
}) {
  const version = String(currentVersion || "unknown");
  const payload = {
    arch,
    channel: getVersionChannel(version),
    check: "automatic",
    platform,
    version,
  };
  const normalizedInstallId =
    typeof installId === "string" ? installId.trim() : "";
  const url = new URL(HELLO_URL);

  for (const [key, value] of Object.entries(payload)) {
    url.searchParams.set(key, value);
  }
  if (normalizedInstallId) {
    url.searchParams.set("installId", normalizedInstallId);
  }

  return url.toString();
}
