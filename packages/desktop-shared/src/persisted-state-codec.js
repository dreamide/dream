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

/** @typedef {import("../../../src/types/ide").AppSettings} AppSettings */
/** @typedef {import("../../../src/types/ide").AppView} AppView */
/** @typedef {import("../../../src/types/ide").BrowserTabState} BrowserTabState */
/** @typedef {import("../../../src/types/ide").ChatConfig} ChatConfig */
/** @typedef {import("../../../src/types/ide").ChatPermissionMode} ChatPermissionMode */
/** @typedef {import("../../../src/types/ide").ChatSortOrder} ChatSortOrder */
/** @typedef {import("../../../src/types/ide").PanelSizes} PanelSizes */
/** @typedef {import("../../../src/types/ide").PanelVisibility} PanelVisibility */
/** @typedef {import("../../../src/types/ide").PersistedIdeState} PersistedIdeState */
/** @typedef {import("../../../src/types/ide").ProjectConfig} ProjectConfig */
/** @typedef {import("../../../src/types/ide").ProjectReference} ProjectReference */
/** @typedef {import("../../../src/types/ide").ProjectUiState} ProjectUiState */
/** @typedef {import("../../../src/types/ide").ProjectWorktreeInfo} ProjectWorktreeInfo */
/** @typedef {import("../../../src/types/ide").ProjectStandaloneInfo} ProjectStandaloneInfo */
/** @typedef {import("../../../src/types/ide").RightPanelView} RightPanelView */
/** @typedef {import("../../../src/types/ide").SavedPrompt} SavedPrompt */
/** @typedef {import("../../../src/types/ide").StashItem} StashItem */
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
  normalizeSshHosts,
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
