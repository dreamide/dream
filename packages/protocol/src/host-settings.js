// @ts-check
// Host settings: the run defaults a Host keeps for every client, so a run
// can start with no more than a chat and a message. The names and meanings
// are the desktop settings' own (`AppSettings`), so the model-selection
// rules (model-selection.js) read either.
//
// Pure (no Node built-ins): the renderer and the Host both read it.
import { CHAT_PERMISSION_MODES } from "./chat-permissions.js";
import { decodeSelectedModels, isReasoningEffort } from "./model-selection.js";
import {
  PROVIDER_CAPABILITIES,
  PROVIDER_IDS,
} from "./provider-capabilities.js";

/** @typedef {import("./chat-permissions.js").ChatPermissionMode} PermissionMode */

/** The permission modes a run may have. */
export const PERMISSION_MODES = CHAT_PERMISSION_MODES;

/**
 * Each Provider's selected-models setting, as the desktop names it.
 * @type {string[]}
 */
const SELECTED_MODELS_KEYS = PROVIDER_IDS.map(
  (provider) => PROVIDER_CAPABILITIES[provider].selectedModelsSetting,
);

/** Every Host setting's name: the matching desktop setting's. */
export const HOST_SETTING_KEYS = Object.freeze([
  "changeCheckpoints",
  "defaultGitGenerationModel",
  "defaultGitGenerationModelSpeed",
  "defaultGitGenerationReasoningEffort",
  "defaultModel",
  "defaultModelSpeed",
  "defaultPermissionMode",
  "defaultReasoningEffort",
  "disabledProviders",
  ...SELECTED_MODELS_KEYS,
]);

/** What a Host that was never given a setting uses. */
export const DEFAULT_HOST_SETTINGS = Object.freeze({
  changeCheckpoints: true,
  defaultGitGenerationModel: "",
  defaultGitGenerationModelSpeed: "standard",
  defaultGitGenerationReasoningEffort: "low",
  defaultModel: "",
  defaultModelSpeed: "standard",
  defaultPermissionMode: "full-access",
  defaultReasoningEffort: null,
  disabledProviders: [],
  ...decodeSelectedModels({}),
});

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * One setting's value, cleaned, or undefined when `value` is not one it
 * may have.
 * @param {string} key
 * @param {unknown} value
 */
export const normalizeHostSetting = (key, value) => {
  switch (key) {
    case "changeCheckpoints":
      return typeof value === "boolean" ? value : undefined;
    case "defaultModel":
    case "defaultGitGenerationModel":
      return typeof value === "string" ? value.trim() : undefined;
    case "defaultModelSpeed":
    case "defaultGitGenerationModelSpeed":
      return value === "standard" || value === "fast" ? value : undefined;
    case "defaultReasoningEffort":
    case "defaultGitGenerationReasoningEffort":
      return value === null || isReasoningEffort(value) ? value : undefined;
    case "defaultPermissionMode":
      return PERMISSION_MODES.includes(/** @type {any} */ (value))
        ? value
        : undefined;
    case "disabledProviders":
      return Array.isArray(value)
        ? [...new Set(value.filter((id) => PROVIDER_IDS.includes(id)))]
        : undefined;
    default:
      if (!SELECTED_MODELS_KEYS.includes(key)) return undefined;
      return Array.isArray(value)
        ? /** @type {Record<string, string[]>} */ (
            decodeSelectedModels({ [key]: value })
          )[key]
        : undefined;
  }
};

/**
 * The settings `raw` names, cleaned: only Host settings, each a value it
 * may have. What `raw` leaves out stays out.
 * @param {unknown} raw
 * @returns {Record<string, unknown>}
 */
export const pickHostSettings = (raw) => {
  if (!isRecord(raw)) return {};
  /** @type {Record<string, unknown>} */
  const picked = {};
  for (const key of HOST_SETTING_KEYS) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = normalizeHostSetting(key, raw[key]);
    if (value !== undefined) picked[key] = value;
  }
  return picked;
};

/**
 * Every Host setting: what `stored` holds, the default for the rest.
 * @param {unknown} stored
 */
export const hostSettingsOf = (stored) => ({
  ...DEFAULT_HOST_SETTINGS,
  ...pickHostSettings(stored),
});
