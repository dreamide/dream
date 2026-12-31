// On Windows, Electron's safeStorage encrypts with a key kept in the
// "Local State" file of the session data folder (macOS and Linux keep theirs
// in the OS store). Dream's session data folder is new on every launch, so
// without this each launch would have a key of its own and could not read the
// device credentials the last one saved. The key is itself encrypted for the
// Windows user, so the copy in the user data folder reveals no more.
import {
  mkdirSync,
  readFileSync,
  renameSync,
  watchFile,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const LOCAL_STATE = "Local State";

/** A Local State file's contents, or an empty one when there is none to read. */
const readState = (file) => {
  try {
    const state = JSON.parse(readFileSync(file, "utf8"));
    return state && typeof state === "object" ? state : {};
  } catch {
    return {};
  }
};

/**
 * Starts this launch with the key the last one used, and keeps the key it
 * ends up with: Chromium makes one when there is none, or when it cannot use
 * the one it is given, and writes it several seconds after the app is ready.
 * Call before Electron is ready.
 * @param {{
 *   userData: string,
 *   sessionData: string,
 *   platform?: NodeJS.Platform,
 *   watch?: (file: string, onChange: () => void) => void,
 * }} options
 */
export function keepEncryptionKey({
  userData,
  sessionData,
  platform = process.platform,
  watch = (file, onChange) =>
    watchFile(file, { interval: 1_000, persistent: false }, onChange),
}) {
  if (platform !== "win32") return;
  const saved = path.join(userData, LOCAL_STATE);
  const live = path.join(sessionData, LOCAL_STATE);

  const key = readState(saved).os_crypt;
  if (key?.encrypted_key) {
    mkdirSync(sessionData, { recursive: true });
    writeFileSync(live, JSON.stringify({ os_crypt: key }));
  }

  watch(live, () => {
    const { os_crypt: current } = readState(live);
    const state = readState(saved);
    if (
      !current?.encrypted_key ||
      current.encrypted_key === state.os_crypt?.encrypted_key
    )
      return;
    try {
      const temporary = `${saved}.${process.pid}.tmp`;
      writeFileSync(temporary, JSON.stringify({ ...state, os_crypt: current }));
      renameSync(temporary, saved);
    } catch (error) {
      console.warn("Could not keep the credential encryption key.", error);
    }
  });
}
