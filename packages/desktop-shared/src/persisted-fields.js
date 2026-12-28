// @ts-check
import { normalizeChatPermissionMode } from "@dream/protocol/chat-permissions.js";
import { normalizeMcpServerList } from "@dream/protocol/mcp-servers.js";
import {
  ALL_PROVIDERS,
  decodeSelectedModels,
  normalizeDefaultModelSettings,
  normalizeModelSpeed,
  normalizeProvider,
  normalizeReasoningEffort,
} from "@dream/protocol/model-selection.js";
import { normalizeLocalePreference } from "./locales.js";

/** @typedef {import("../../../src/types/ide").AppSettings} AppSettings */
/** @typedef {import("../../../src/types/ide").AppView} AppView */
/** @typedef {import("../../../src/types/ide").ChatSortOrder} ChatSortOrder */
/** @typedef {import("../../../src/types/ide").PanelSizes} PanelSizes */
/** @typedef {import("../../../src/types/ide").PanelVisibility} PanelVisibility */
/** @typedef {import("../../../src/types/ide").PersistedIdeState} PersistedIdeState */
/** @typedef {import("../../../src/types/ide").ProjectUiState} ProjectUiState */
/** @typedef {import("../../../src/types/ide").SavedPrompt} SavedPrompt */
/** @typedef {Record<string, unknown>} UnknownRecord */

/** Cursor became Grok Build; its provider was removed. */
export const RETIRED_CURSOR_PROVIDER = "cursor";

/**
 * A saved provider id; what was saved on the removed Cursor provider
 * continues on Grok.
 * @param {unknown} value
 */
export const decodeProvider = (value) =>
  normalizeProvider(value === RETIRED_CURSOR_PROVIDER ? "grok" : value);

// ── Defaults ──────────────────────────────────────────────────────────

export const APP_VIEWS = /** @type {const} */ (["code"]);

/** @type {AppView} */
export const DEFAULT_APP_VIEW = "code";

/** @type {AppSettings} */
export const DEFAULT_SETTINGS = {
  archiveChatsAfterDays: 30,
  autoCompactContext: true,
  defaultGitGenerationModel: "",
  defaultGitGenerationModelSpeed: "standard",
  // Commit messages and PR text are short; low effort keeps them fast.
  defaultGitGenerationReasoningEffort: "low",
  defaultModel: "",
  defaultModelSpeed: "standard",
  defaultPermissionMode: "full-access",
  defaultReasoningEffort: null,
  disabledProviders: [],
  changeCheckpoints: true,
  chatNotifications: true,
  chatNotificationSound: false,
  expandToolCalls: false,
  followAgentBrowser: false,
  groupToolCalls: false,
  keybindings: {},
  locale: "en",
  mcpServers: [],
  showReasoningSummaries: true,
  shellPath: "",
  // Every provider's picked models: none.
  ...decodeSelectedModels({}),
};

/** @type {PanelVisibility} */
export const DEFAULT_PANEL_VISIBILITY = {
  left: false,
  middle: true,
  right: true,
};

/** @type {PanelSizes} */
export const DEFAULT_PANEL_SIZES = {
  chatHistoryPanelWidth: 400,
  leftSidebarWidth: 240,
  rightPanelWidth: 520,
  terminalHeight: 260,
};

/** @type {ProjectUiState} */
export const DEFAULT_PROJECT_UI = {
  activeChatId: null,
  openChatIds: [],
  chatColumnWidths: {},
  chatHistoryPanelOpen: false,
  changesDiffWordWrap: true,
  fileEditorWordWrap: true,
  multiChat: false,
  panelSizes: DEFAULT_PANEL_SIZES,
  rightPanelOpen: DEFAULT_PANEL_VISIBILITY.right,
  rightPanelView: "git",
  stashItems: [],
};

/** @returns {PersistedIdeState} */
export const createEmptyPersistedState = () => ({
  ...plainPersistedFieldsOf({}),
  activeProjectId: null,
  savedPrompts: [],
  activeBrowserTabIdByProject: {},
  browserTabsByProject: {},
  chats: [],
  closedProjects: [],
  messagesByChatId: {},
  projects: [],
  settings: { ...DEFAULT_SETTINGS },
});

// ── Small readers over unknown input ──────────────────────────────────

/**
 * @param {unknown} value
 * @returns {value is UnknownRecord}
 */
export const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * @param {unknown} value
 * @returns {UnknownRecord}
 */
export const asRecord = (value) => (isRecord(value) ? value : {});

/**
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string}
 */
export const asString = (value, fallback = "") =>
  typeof value === "string" ? value : fallback;

/**
 * A non-empty, trimmed string or `null`.
 * @param {unknown} value
 * @returns {string | null}
 */
export const asNullableString = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * @param {unknown} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
export const asBoolean = (value, fallback) =>
  typeof value === "boolean" ? value : fallback;

/**
 * @param {unknown} value
 * @returns {string | null}
 */
export const asTimestamp = (value) => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed && Number.isFinite(Date.parse(trimmed)) ? trimmed : null;
};

/**
 * Unique, trimmed, non-empty strings in first-seen order.
 * @param {unknown} value
 * @returns {string[]}
 */
export const asIdList = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set();
  /** @type {string[]} */
  const ids = [];
  for (const item of value) {
    const id = typeof item === "string" ? item.trim() : "";
    if (!id || seen.has(id)) {
      continue;
    }

    seen.add(id);
    ids.push(id);
  }

  return ids;
};

// ── Field normalizers ─────────────────────────────────────────────────

/**
 * @param {unknown} value
 * @returns {AppView | null}
 */
export const normalizeAppView = (value) =>
  typeof value === "string" &&
  /** @type {readonly string[]} */ (APP_VIEWS).includes(value)
    ? /** @type {AppView} */ (value)
    : null;

/**
 * @param {unknown} value
 * @returns {ChatSortOrder}
 */
const normalizeChatSort = (value) =>
  value === "createdDesc" || value === "createdAsc" || value === "titleAsc"
    ? value
    : "recent";

/**
 * Only the displayed windows and their original time anchor survive a
 * restart. CLI errors, notes and usage statistics stay out of the workspace.
 * @param {unknown} value
 * @returns {PersistedIdeState["planUsage"]}
 */
const normalizePlanUsage = (value) => {
  const raw = asRecord(value);
  /** @type {PersistedIdeState["planUsage"]} */
  const plans = {};
  for (const provider of ALL_PROVIDERS) {
    const result = asRecord(raw[provider]);
    const fetchedAt = asTimestamp(result.fetchedAt);
    if (!fetchedAt || !Array.isArray(result.limits)) continue;
    const limits = result.limits.flatMap((window) => {
      const { label, usedPercent, resetAt, resetAfterSeconds } =
        asRecord(window);
      if (
        typeof label !== "string" ||
        !label.trim() ||
        typeof usedPercent !== "number" ||
        !Number.isFinite(usedPercent)
      )
        return [];
      return [
        {
          label,
          usedPercent,
          resetAt: asTimestamp(resetAt),
          resetAfterSeconds:
            typeof resetAfterSeconds === "number" &&
            Number.isFinite(resetAfterSeconds)
              ? resetAfterSeconds
              : null,
        },
      ];
    });
    if (limits.length) plans[provider] = { fetchedAt, limits };
  }
  return plans;
};

/**
 * The plain persisted fields: each is one `config` row whose value does not
 * depend on any other field, so it is declared here once, as its decoder (a
 * decoder given nothing answers the field's default). The empty state,
 * decoding, encoding, the `config` rows, the store's initial state, its
 * hydration and save, and the save scheduler's config slice all follow this
 * table. Fields that depend on others (the active project, browser tabs)
 * are handled by the workspace codec and row mapping.
 */
export const PLAIN_PERSISTED_FIELDS =
  /** @satisfies {{ [K in keyof PersistedIdeState]?: (value: unknown) => PersistedIdeState[K] }} */ ({
    appView: (value) => normalizeAppView(value) ?? DEFAULT_APP_VIEW,
    chatSort: normalizeChatSort,
    planUsage: normalizePlanUsage,
  });

/** @typedef {keyof typeof PLAIN_PERSISTED_FIELDS} PlainPersistedField */
/** @typedef {Pick<PersistedIdeState, PlainPersistedField>} PlainPersistedFields */

/** @type {readonly PlainPersistedField[]} */
export const PLAIN_PERSISTED_FIELD_NAMES =
  /** @type {PlainPersistedField[]} */ (Object.keys(PLAIN_PERSISTED_FIELDS));

/**
 * The plain persisted fields of `source`, each decoded: its default when
 * absent or not valid.
 * @param {unknown} source
 * @returns {PlainPersistedFields}
 */
export const plainPersistedFieldsOf = (source) => {
  const record = asRecord(source);
  return /** @type {PlainPersistedFields} */ (
    Object.fromEntries(
      PLAIN_PERSISTED_FIELD_NAMES.map((name) => [
        name,
        PLAIN_PERSISTED_FIELDS[name](record[name]),
      ]),
    )
  );
};

/**
 * Saved prompts, dropping anything without an id or prompt text.
 * @param {unknown} value
 * @returns {SavedPrompt[]}
 */
export const normalizeSavedPrompts = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }

  const seenIds = new Set();
  /** @type {SavedPrompt[]} */
  const savedPrompts = [];
  for (const raw of value) {
    if (!isRecord(raw)) {
      continue;
    }

    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id || seenIds.has(id) || typeof raw.prompt !== "string") {
      continue;
    }

    seenIds.add(id);
    const createdAt =
      asNullableString(raw.createdAt) ?? new Date().toISOString();
    savedPrompts.push({
      createdAt,
      id,
      name: asString(raw.name),
      prompt: raw.prompt,
      updatedAt: asNullableString(raw.updatedAt) ?? createdAt,
    });
  }

  return savedPrompts;
};

const KEYBINDING_ACTION_ID_PATTERN = /^[A-Za-z][A-Za-z0-9]*$/;
const KEYBINDING_MAX_LENGTH = 64;

/**
 * Keyboard shortcut overrides: action id -> chord text, or `null` for "no
 * shortcut". Chords are kept as text; the renderer parses them and falls
 * back to the default for one it cannot read, so an id or chord from a newer
 * version survives a round trip through an older one.
 * @param {unknown} value
 * @returns {AppSettings["keybindings"]}
 */
const normalizeKeybindings = (value) => {
  /** @type {AppSettings["keybindings"]} */
  const keybindings = {};
  for (const [id, chord] of Object.entries(asRecord(value))) {
    if (!KEYBINDING_ACTION_ID_PATTERN.test(id)) {
      continue;
    }
    if (chord === null) {
      keybindings[id] = null;
    } else if (
      typeof chord === "string" &&
      chord.trim() !== "" &&
      chord.length <= KEYBINDING_MAX_LENGTH
    ) {
      keybindings[id] = chord.trim();
    }
  }
  return keybindings;
};

/**
 * Settings with every field present and valid, and the default models
 * repaired against the models actually selected. Understands the retired
 * keys `autoArchiveChatsAfterDays`, `expandShellToolParts` and
 * `expandEditToolParts`.
 * @param {unknown} value
 * @returns {AppSettings}
 */
export const normalizeSettings = (value) => {
  const raw = asRecord(value);
  const archiveDays = [
    raw.archiveChatsAfterDays,
    raw.autoArchiveChatsAfterDays,
  ].find(
    (days) => typeof days === "number" && Number.isInteger(days) && days > 0,
  );

  /** @type {AppSettings} */
  const settings = {
    archiveChatsAfterDays:
      typeof archiveDays === "number"
        ? archiveDays
        : DEFAULT_SETTINGS.archiveChatsAfterDays,
    autoCompactContext: asBoolean(
      raw.autoCompactContext,
      DEFAULT_SETTINGS.autoCompactContext,
    ),
    ...decodeSelectedModels(raw),
    defaultModel: asString(raw.defaultModel),
    defaultGitGenerationModel: asString(raw.defaultGitGenerationModel),
    defaultGitGenerationModelSpeed: normalizeModelSpeed(
      raw.defaultGitGenerationModelSpeed,
    ),
    // A stored `null` is the explicit "medium" choice; a missing key is a
    // profile from before the setting existed, which keeps the original low.
    defaultGitGenerationReasoningEffort:
      raw.defaultGitGenerationReasoningEffort === undefined
        ? DEFAULT_SETTINGS.defaultGitGenerationReasoningEffort
        : normalizeReasoningEffort(raw.defaultGitGenerationReasoningEffort),
    defaultModelSpeed: normalizeModelSpeed(raw.defaultModelSpeed),
    defaultPermissionMode: normalizeChatPermissionMode(
      raw.defaultPermissionMode,
      undefined,
      DEFAULT_SETTINGS.defaultPermissionMode,
    ),
    defaultReasoningEffort: normalizeReasoningEffort(
      raw.defaultReasoningEffort,
    ),
    disabledProviders: Array.isArray(raw.disabledProviders)
      ? ALL_PROVIDERS.filter((provider) =>
          /** @type {unknown[]} */ (raw.disabledProviders).includes(provider),
        )
      : [],
    changeCheckpoints: asBoolean(
      raw.changeCheckpoints,
      DEFAULT_SETTINGS.changeCheckpoints,
    ),
    chatNotifications: asBoolean(
      raw.chatNotifications,
      DEFAULT_SETTINGS.chatNotifications,
    ),
    chatNotificationSound: asBoolean(
      raw.chatNotificationSound,
      DEFAULT_SETTINGS.chatNotificationSound,
    ),
    expandToolCalls:
      typeof raw.expandToolCalls === "boolean"
        ? raw.expandToolCalls
        : typeof raw.expandShellToolParts === "boolean" ||
            typeof raw.expandEditToolParts === "boolean"
          ? raw.expandShellToolParts === true ||
            raw.expandEditToolParts === true
          : DEFAULT_SETTINGS.expandToolCalls,
    followAgentBrowser: asBoolean(
      raw.followAgentBrowser,
      DEFAULT_SETTINGS.followAgentBrowser,
    ),
    groupToolCalls: asBoolean(
      raw.groupToolCalls,
      DEFAULT_SETTINGS.groupToolCalls,
    ),
    keybindings: normalizeKeybindings(raw.keybindings),
    locale: normalizeLocalePreference(raw.locale),
    mcpServers: normalizeMcpServerList(raw.mcpServers),
    showReasoningSummaries: asBoolean(
      raw.showReasoningSummaries,
      DEFAULT_SETTINGS.showReasoningSummaries,
    ),
    shellPath: asString(raw.shellPath),
  };

  return normalizeDefaultModelSettings(settings);
};
