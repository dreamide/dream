// @ts-check
// The persisted-state codec: the client's saved workspace.
//
// One interface, used by the renderer and the desktop's process, that owns the
// shape of everything a client persists: the defaults, how a raw value read
// from disk (or from an older version of the app) is repaired into a valid
// `PersistedIdeState`, how live store state is trimmed down to what deserves
// to be saved, and how its workspace and settings map to database rows:
//
//   decodePersistedState   raw (rows, IPC payload, legacy blob) -> valid state
//   decodeCatalogEntries   a Host's catalog entries -> projects and chats
//   encodePersistedState   live store state -> what gets saved
//   workspaceRowsOf        open and closed projects -> workspace rows
//   stateToConfig/FromConfig  top-level fields and settings <-> config rows
//
// A Project's and a chat's catalog rows are the Protocol's
// (@dream/protocol/catalog-entries.js). No dependency on Electron, Node or
// the DOM, so it runs unchanged in the renderer bundle, the desktop's
// process and the save worker.

/** @typedef {import("./workspace.js").AppSettings} AppSettings */
/** @typedef {import("./workspace.js").AppView} AppView */
/** @typedef {import("./workspace.js").BrowserTabState} BrowserTabState */
/** @typedef {import("./workspace.js").ChatConfig} ChatConfig */
/** @typedef {import("./workspace.js").ChatPermissionMode} ChatPermissionMode */
/** @typedef {import("./workspace.js").ChatSortOrder} ChatSortOrder */
/** @typedef {import("./workspace.js").PanelSizes} PanelSizes */
/** @typedef {import("./workspace.js").PanelVisibility} PanelVisibility */
/** @typedef {import("./workspace.js").PersistedIdeState} PersistedIdeState */
/** @typedef {import("./workspace.js").ProjectConfig} ProjectConfig */
/** @typedef {import("./workspace.js").ProjectReference} ProjectReference */
/** @typedef {import("./workspace.js").ProjectUiState} ProjectUiState */
/** @typedef {import("./workspace.js").ProjectWorktreeInfo} ProjectWorktreeInfo */
/** @typedef {import("./workspace.js").ProjectStandaloneInfo} ProjectStandaloneInfo */
/** @typedef {import("./workspace.js").RightPanelView} RightPanelView */
/** @typedef {import("./workspace.js").SavedPrompt} SavedPrompt */
/** @typedef {import("./workspace.js").StashItem} StashItem */
/** @typedef {import("ai").UIMessage} UIMessage */
/** @typedef {Record<string, unknown>} UnknownRecord */
/** @typedef {import("./persisted-fields.js").PlainPersistedField} PlainPersistedField */
/** @typedef {import("./persisted-fields.js").PlainPersistedFields} PlainPersistedFields */
/** @typedef {import("./workspace-rows.js").ProjectWorkspaceRow} ProjectWorkspaceRow */

export {
  APP_VIEWS,
  createEmptyPersistedState,
  DEFAULT_APP_VIEW,
  DEFAULT_PANEL_SIZES,
  DEFAULT_PANEL_VISIBILITY,
  DEFAULT_PROJECT_UI,
  DEFAULT_SETTINGS,
  normalizeAppView,
  PLAIN_PERSISTED_FIELD_NAMES,
  PLAIN_PERSISTED_FIELDS,
  plainPersistedFieldsOf,
} from "./persisted-fields.js";
export {
  chatsByProjectOf,
  createDefaultChatConfig,
  ensureActiveChatForProject,
  ensureActiveProject,
  normalizeProjectUi,
  projectDirectoryKey,
  sanitizeProjectUiForChats,
} from "./persisted-projects.js";
export {
  decodeCatalogEntries,
  decodePersistedState,
  encodePersistedState,
} from "./persisted-workspace.js";
export {
  mergeWorkspaceAndCatalog,
  projectToWorkspaceRow,
  stateFromConfig,
  stateToConfig,
  workspaceRowsOf,
} from "./workspace-rows.js";
