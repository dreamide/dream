// @ts-check
import {
  normalizeSavedPrompts,
  normalizeSettings,
  PLAIN_PERSISTED_FIELDS,
} from "./persisted-fields.js";

// Opt personal preferences in explicitly. Provider defaults, MCP servers,
// terminal paths and archive policy must never follow a user to another Host.
export const APPLICATION_SETTINGS = /** @type {const} */ ([
  "locale",
  "keybindings",
  "chatNotifications",
  "chatNotificationSound",
  "showReasoningSummaries",
  "expandToolCalls",
  "groupToolCalls",
  "followAgentBrowser",
]);

/** @typedef {Pick<import("./workspace.js").AppSettings, typeof APPLICATION_SETTINGS[number]>} PersonalSettings */

/** @param {{settings?: unknown, chatSort?: unknown, savedPrompts?: unknown}} raw */
export function applicationPreferences(raw) {
  const settings = normalizeSettings(raw.settings);
  return {
    settings: /** @type {PersonalSettings} */ (
      Object.fromEntries(
        APPLICATION_SETTINGS.map((key) => [key, settings[key]]),
      )
    ),
    chatSort: PLAIN_PERSISTED_FIELDS.chatSort(raw.chatSort),
    savedPrompts: normalizeSavedPrompts(raw.savedPrompts),
  };
}
