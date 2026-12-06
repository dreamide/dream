// @ts-check
// The persisted-state codec.
//
// One module, used by the renderer and the main process, that owns the shape
// of everything Dream persists: the defaults, how a raw value read from disk
// (or from an older version of the app) is repaired into a valid
// `PersistedIdeState`, how live store state is trimmed down to what deserves
// to be saved, and how projects, chats and settings map to database rows.
//
// The rules used to be written twice, once per side of the renderer <-> main
// IPC seam, and drifted. Now a persisted field is added here, once:
//
//   decodePersistedState   raw (rows, IPC payload, legacy blob) -> valid state
//   encodePersistedState   live store state -> what gets saved
//   projectToRow/FromRow   ProjectConfig  <-> projects row + metadata blob
//   chatToRow/FromRow      ChatConfig     <-> chats row + metadata blob
//   stateToConfig/FromConfig  top-level fields and settings <-> config rows
//
// It has no dependency on Electron, Node or the DOM, so it runs unchanged in
// the renderer bundle, the main process and the save worker.

import { normalizeMcpServerList } from "../api/chat/mcp-servers.js";
import { normalizeChatPermissionMode } from "./chat-permissions.js";
import { normalizeHostConnections } from "./host-connections.js";
import { normalizeLocalePreference } from "./locales.js";
import {
  ALL_PROVIDERS,
  decodeSelectedModels,
  getDefaultModelSelection,
  getPreferredDefaultModel,
  normalizeDefaultModelSettings,
  normalizeModelIdFor,
  normalizeModelSpeed,
  normalizeProvider,
  normalizeReasoningEffort,
} from "./model-selection.js";
import { isBuiltInKind, projectKindOf } from "./project-kinds.js";
import {
  DEFAULT_SPARKLES_PALETTE,
  normalizeSparklesPaletteName,
} from "./sparkles-palettes.js";

/** @typedef {import("../../src/types/ide").AppSettings} AppSettings */
/** @typedef {import("../../src/types/ide").AppView} AppView */
/** @typedef {import("../../src/types/ide").BrowserTabState} BrowserTabState */
/** @typedef {import("../../src/types/ide").ChatConfig} ChatConfig */
/** @typedef {import("../../src/types/ide").ChatPermissionMode} ChatPermissionMode */
/** @typedef {import("../../src/types/ide").ChatSortOrder} ChatSortOrder */
/** @typedef {import("../../src/types/ide").PanelSizes} PanelSizes */
/** @typedef {import("../../src/types/ide").PanelVisibility} PanelVisibility */
/** @typedef {import("../../src/types/ide").PersistedIdeState} PersistedIdeState */
/** @typedef {import("../../src/types/ide").ProjectConfig} ProjectConfig */
/** @typedef {import("../../src/types/ide").ProjectReference} ProjectReference */
/** @typedef {import("../../src/types/ide").ProjectUiState} ProjectUiState */
/** @typedef {import("../../src/types/ide").ProjectWorktreeInfo} ProjectWorktreeInfo */
/** @typedef {import("../../src/types/ide").ProjectStandaloneInfo} ProjectStandaloneInfo */
/** @typedef {import("../../src/types/ide").RightPanelView} RightPanelView */
/** @typedef {import("../../src/types/ide").SavedPrompt} SavedPrompt */
/** @typedef {import("../../src/types/ide").StashItem} StashItem */
/** @typedef {import("ai").UIMessage} UIMessage */
/** @typedef {Record<string, unknown>} UnknownRecord */

/** Cursor became Grok Build; its provider was removed. */
const RETIRED_CURSOR_PROVIDER = "cursor";

/**
 * A saved provider id; what was saved on the removed Cursor provider
 * continues on Grok.
 * @param {unknown} value
 */
const decodeProvider = (value) =>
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
  sshHosts: [],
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
const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * @param {unknown} value
 * @returns {UnknownRecord}
 */
const asRecord = (value) => (isRecord(value) ? value : {});

/**
 * @param {unknown} value
 * @param {string} [fallback]
 * @returns {string}
 */
const asString = (value, fallback = "") =>
  typeof value === "string" ? value : fallback;

/**
 * A non-empty, trimmed string or `null`.
 * @param {unknown} value
 * @returns {string | null}
 */
const asNullableString = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * @param {unknown} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
const asBoolean = (value, fallback) =>
  typeof value === "boolean" ? value : fallback;

/**
 * @param {unknown} value
 * @returns {string | null}
 */
const asTimestamp = (value) => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed && Number.isFinite(Date.parse(trimmed)) ? trimmed : null;
};

/**
 * Unique, trimmed, non-empty strings in first-seen order.
 * @param {unknown} value
 * @returns {string[]}
 */
const asIdList = (value) => {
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

/**
 * @param {string} projectPath
 * @returns {string}
 */
const getProjectName = (projectPath) =>
  projectPath.split(/[\\/]/).filter(Boolean).pop() ?? "project";

/**
 * The key two paths share when they name the same directory. Windows paths
 * compare case-insensitively with forward slashes.
 * @param {string} projectPath
 * @returns {string}
 */
export const normalizeProjectPathKey = (projectPath) => {
  const trimmed = projectPath.trim();
  const withoutTrailingSeparators = trimmed.replace(/[\\/]+$/, "") || trimmed;
  const normalized = withoutTrailingSeparators.replace(/\\/g, "/");
  const isWindowsPath =
    /^[a-zA-Z]:\//.test(normalized) || projectPath.includes("\\");

  return isWindowsPath ? normalized.toLowerCase() : normalized;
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
 * @returns {value is RightPanelView}
 */
const isRightPanelView = (value) =>
  value === "browser" ||
  value === "explorer" ||
  value === "terminal" ||
  value === "stash" ||
  value === "git" ||
  value === "botActivity" ||
  value === "botSchedules" ||
  value === "botMemory";

/**
 * The saved right-panel view, or the default. The pull request and changes
 * views became tabs of the Git view, so a saved "pull-requests" or "changes"
 * opens Git (whose first tab is the changes). The retired "botProfile" and
 * "botSettings" views open Bot activity (settings moved to a dialog), and
 * "botIdentity" opens Bot memory.
 *
 * @param {unknown} value
 * @returns {RightPanelView}
 */
const normalizeRightPanelView = (value) => {
  if (value === "pull-requests" || value === "changes") {
    return "git";
  }
  if (value === "botProfile" || value === "botSettings") {
    return "botActivity";
  }
  if (value === "botIdentity") {
    return "botMemory";
  }
  return isRightPanelView(value) ? value : DEFAULT_PROJECT_UI.rightPanelView;
};

/**
 * @param {unknown} value
 * @returns {ChatSortOrder}
 */
const normalizeChatSort = (value) =>
  value === "createdDesc" || value === "createdAsc" || value === "titleAsc"
    ? value
    : "recent";

/**
 * The plain persisted fields: each is one `config` row whose value does not
 * depend on any other field, so it is declared here once, as its decoder (a
 * decoder given nothing answers the field's default). The empty state,
 * decoding, encoding, the `config` rows, the store's initial state, its
 * hydration and save, and the save scheduler's config slice all follow this
 * table. Fields that depend on others (the active project, browser tabs)
 * keep their own handling below.
 */
export const PLAIN_PERSISTED_FIELDS =
  /** @satisfies {{ [K in keyof PersistedIdeState]?: (value: unknown) => PersistedIdeState[K] }} */ ({
    appView: (value) => normalizeAppView(value) ?? DEFAULT_APP_VIEW,
    chatSort: normalizeChatSort,
    hostConnections: normalizeHostConnections,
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
 * @param {unknown} value
 * @returns {value is ProjectReference}
 */
const isProjectReference = (value) => {
  if (!isRecord(value)) {
    return false;
  }

  return (
    (value.kind === "file" || value.kind === "folder") &&
    typeof value.name === "string" &&
    typeof value.parentPath === "string" &&
    typeof value.path === "string" &&
    value.path.trim().length > 0
  );
};

/**
 * @param {unknown} value
 * @returns {StashItem | null}
 */
const normalizeStashItem = (value) => {
  if (!isRecord(value)) {
    return null;
  }

  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) {
    return null;
  }

  const createdAt =
    asNullableString(value.createdAt) ?? new Date().toISOString();

  return {
    createdAt,
    id,
    model: asString(value.model),
    modelSpeed: normalizeModelSpeed(value.modelSpeed),
    ...(typeof value.newChat === "boolean" ? { newChat: value.newChat } : {}),
    permissionMode: normalizeChatPermissionMode(
      value.permissionMode,
      value.agentMode,
    ),
    provider: decodeProvider(value.provider),
    reasoningEffort: normalizeReasoningEffort(value.reasoningEffort),
    references: Array.isArray(value.references)
      ? value.references.filter(isProjectReference)
      : [],
    text: asString(value.text),
    updatedAt: asNullableString(value.updatedAt) ?? createdAt,
  };
};

/**
 * @param {unknown} value
 * @returns {StashItem[]}
 */
const normalizeStashItems = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }

  const seenIds = new Set();
  /** @type {StashItem[]} */
  const items = [];
  for (const rawItem of value) {
    const item = normalizeStashItem(rawItem);
    if (!item || seenIds.has(item.id)) {
      continue;
    }

    seenIds.add(item.id);
    items.push(item);
  }

  return items;
};

/**
 * @param {unknown} value
 * @returns {BrowserTabState | null}
 */
const normalizeBrowserTab = (value) => {
  if (!isRecord(value)) {
    return null;
  }

  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) {
    return null;
  }

  return {
    canGoBack: value.canGoBack === true,
    canGoForward: value.canGoForward === true,
    id,
    title: asString(value.title).trim() || "New Tab",
    url: asString(value.url).trim(),
    zoomFactor:
      typeof value.zoomFactor === "number" && Number.isFinite(value.zoomFactor)
        ? value.zoomFactor
        : 1,
  };
};

/**
 * @param {unknown} value
 * @param {Set<string>} knownProjectIds
 * @returns {Record<string, BrowserTabState[]>}
 */
const normalizeBrowserTabsByProject = (value, knownProjectIds) => {
  if (!isRecord(value)) {
    return {};
  }

  /** @type {Record<string, BrowserTabState[]>} */
  const normalized = {};
  for (const [projectId, rawTabs] of Object.entries(value)) {
    const normalizedProjectId = projectId.trim();
    if (
      !normalizedProjectId ||
      !knownProjectIds.has(normalizedProjectId) ||
      !Array.isArray(rawTabs)
    ) {
      continue;
    }

    const seenTabIds = new Set();
    /** @type {BrowserTabState[]} */
    const tabs = [];
    for (const rawTab of rawTabs) {
      const tab = normalizeBrowserTab(rawTab);
      if (!tab || seenTabIds.has(tab.id)) {
        continue;
      }
      seenTabIds.add(tab.id);
      tabs.push(tab);
    }

    if (tabs.length > 0) {
      normalized[normalizedProjectId] = tabs;
    }
  }

  return normalized;
};

/**
 * Every project with tabs gets an active tab; a stale choice falls back to
 * the first tab.
 * @param {unknown} value
 * @param {Record<string, BrowserTabState[]>} browserTabsByProject
 * @returns {Record<string, string | null>}
 */
const normalizeActiveBrowserTabIds = (value, browserTabsByProject) => {
  const requested = asRecord(value);
  /** @type {Record<string, string | null>} */
  const normalized = {};
  for (const [projectId, tabs] of Object.entries(browserTabsByProject)) {
    const activeTabId =
      typeof requested[projectId] === "string"
        ? requested[projectId].trim()
        : "";
    normalized[projectId] = tabs.some((tab) => tab.id === activeTabId)
      ? activeTabId
      : (tabs[0]?.id ?? null);
  }

  return normalized;
};

/**
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} minimum
 * @returns {number}
 */
const normalizePanelSize = (value, fallback, minimum) =>
  typeof value === "number" && Number.isFinite(value) && value >= minimum
    ? value
    : fallback;

/**
 * @param {unknown} value
 * @param {PanelSizes} [fallback]
 * @returns {PanelSizes}
 */
const normalizePanelSizes = (value, fallback = DEFAULT_PANEL_SIZES) => {
  const sizes = asRecord(value);
  return {
    chatHistoryPanelWidth: Math.min(
      500,
      normalizePanelSize(
        sizes.chatHistoryPanelWidth,
        fallback.chatHistoryPanelWidth,
        200,
      ),
    ),
    leftSidebarWidth: normalizePanelSize(
      sizes.leftSidebarWidth,
      fallback.leftSidebarWidth,
      160,
    ),
    rightPanelWidth: normalizePanelSize(
      sizes.rightPanelWidth,
      fallback.rightPanelWidth,
      200,
    ),
    terminalHeight: normalizePanelSize(
      sizes.terminalHeight,
      fallback.terminalHeight,
      120,
    ),
  };
};

/**
 * @param {unknown} value
 * @returns {Record<string, number>}
 */
const normalizeChatColumnWidths = (value) => {
  /** @type {Record<string, number>} */
  const widths = {};
  for (const [chatId, width] of Object.entries(asRecord(value))) {
    if (typeof width === "number" && Number.isFinite(width) && width > 0) {
      widths[chatId] = width;
    }
  }

  return widths;
};

/**
 * @param {unknown} value
 * @returns {ProjectConfig["icon"]}
 */
const normalizeProjectIcon = (value) => {
  if (!isRecord(value)) {
    return null;
  }

  const iconPath = asNullableString(value.path);
  if (!iconPath) {
    return null;
  }

  return {
    mimeType: asNullableString(value.mimeType) ?? "application/octet-stream",
    mtimeMs: typeof value.mtimeMs === "number" ? value.mtimeMs : 0,
    path: iconPath,
    source: asNullableString(value.source) ?? "unknown",
  };
};

/**
 * @param {unknown} value
 * @returns {ProjectWorktreeInfo | null}
 */
const normalizeProjectWorktree = (value) => {
  if (!isRecord(value)) {
    return null;
  }

  const repoRoot = asNullableString(value.repoRoot);
  const mainWorktreePath = asNullableString(value.mainWorktreePath);
  const branch = asNullableString(value.branch);
  if (value.kind !== "worktree" || !repoRoot || !mainWorktreePath || !branch) {
    return null;
  }

  return {
    baseRef: asNullableString(value.baseRef),
    branch,
    createdAt: asNullableString(value.createdAt) ?? new Date().toISOString(),
    kind: "worktree",
    mainWorktreePath,
    managed: value.managed === true,
    parentProjectId: asNullableString(value.parentProjectId),
    repoRoot,
  };
};

/**
 * @param {unknown} value
 * @returns {ProjectStandaloneInfo | null}
 */
const normalizeProjectStandalone = (value) => {
  if (!isRecord(value)) return null;
  const createdAt =
    asNullableString(value.createdAt) ?? new Date(0).toISOString();
  const botId = asNullableString(value.botId);
  // Rows saved before Bots have no kind: they are standalone chats.
  return value.kind === "bot" && botId
    ? { botId, createdAt, kind: "bot" }
    : { createdAt, kind: "chat" };
};

/**
 * @param {unknown} value
 * @returns {ProjectUiState}
 */
const normalizeProjectUi = (value) => {
  const ui = asRecord(value);
  // Older records stored the right panel as `panelVisibility.right`.
  const panelVisibility = asRecord(ui.panelVisibility);

  return {
    activeChatId: asNullableString(ui.activeChatId),
    openChatIds: asIdList(ui.openChatIds),
    chatColumnWidths: normalizeChatColumnWidths(ui.chatColumnWidths),
    chatHistoryPanelOpen: asBoolean(
      ui.chatHistoryPanelOpen,
      DEFAULT_PROJECT_UI.chatHistoryPanelOpen,
    ),
    changesDiffWordWrap: asBoolean(
      ui.changesDiffWordWrap,
      DEFAULT_PROJECT_UI.changesDiffWordWrap,
    ),
    fileEditorWordWrap: asBoolean(
      ui.fileEditorWordWrap,
      DEFAULT_PROJECT_UI.fileEditorWordWrap,
    ),
    multiChat: asBoolean(ui.multiChat, DEFAULT_PROJECT_UI.multiChat),
    panelSizes: normalizePanelSizes(ui.panelSizes),
    rightPanelOpen: asBoolean(
      ui.rightPanelOpen,
      asBoolean(panelVisibility.right, DEFAULT_PROJECT_UI.rightPanelOpen),
    ),
    rightPanelView: normalizeRightPanelView(ui.rightPanelView),
    stashItems: normalizeStashItems(ui.stashItems),
  };
};

/**
 * @param {unknown} value
 * @param {AppSettings} settings
 * @returns {ProjectConfig | null}
 */
const normalizeProject = (value, settings) => {
  if (!isRecord(value)) {
    return null;
  }

  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) {
    return null;
  }
  // Dream's views show standalone chats, Bots and folders. A Project of a
  // client's own kind is left out rather than read as a standalone chat: a
  // host that does not filter by kind (one released before kinds) still
  // lists it, and a view that showed it would write it back as a chat.
  if (!isBuiltInKind(projectKindOf(value.standalone))) {
    return null;
  }
  const hostId = getProjectHostId(value);

  const path = asString(value.path);
  const provider = decodeProvider(value.provider);
  const rawModel = asString(value.model);
  const model = normalizeModelIdFor(provider, rawModel.trim());

  return {
    id,
    // Only a project on another host says so; absent means the local host.
    ...(hostId === LOCAL_HOST_ID ? {} : { hostId }),
    icon: normalizeProjectIcon(value.icon),
    lastUsedAt: asTimestamp(value.lastUsedAt),
    name: asString(value.name).trim() || getProjectName(path),
    path,
    runCommand: asString(value.runCommand, "pnpm dev"),
    // `previewUrl` is the pre-browser-panel name for the same field.
    browserUrl: asString(value.browserUrl, asString(value.previewUrl)),
    provider,
    model: model || getPreferredDefaultModel(settings),
    modelSpeed: normalizeModelSpeed(value.modelSpeed),
    reasoningEffort: normalizeReasoningEffort(value.reasoningEffort),
    ui: normalizeProjectUi(value.ui),
    worktree: normalizeProjectWorktree(value.worktree),
    standalone: normalizeProjectStandalone(value.standalone),
  };
};

/**
 * @param {unknown} value
 * @param {Map<string, ProjectConfig>} projectsById
 * @param {ChatPermissionMode} legacyPermissionMode
 * @returns {ChatConfig | null}
 */
const normalizeChat = (value, projectsById, legacyPermissionMode) => {
  if (!isRecord(value)) {
    return null;
  }

  const id = typeof value.id === "string" ? value.id.trim() : "";
  const project =
    typeof value.projectId === "string"
      ? projectsById.get(value.projectId)
      : undefined;
  if (!id || !project) {
    return null;
  }

  const createdAt =
    asNullableString(value.createdAt) ?? new Date().toISOString();
  const provider = decodeProvider(value.provider);
  const rawModel = asString(value.model, project.model);
  const model = normalizeModelIdFor(provider, rawModel.trim());
  const branchedFrom = asRecord(value.branchedFrom);
  const branchChatId = asNullableString(branchedFrom.chatId);
  const branchMessageId = asNullableString(branchedFrom.messageId);
  // Grok cannot resume a Cursor session.
  /** @type {UnknownRecord} */
  const remote = value.provider === RETIRED_CURSOR_PROVIDER ? {} : value;
  const remoteModelSpeed = asNullableString(
    remote.remoteConversationModelSpeed,
  );
  const delegatedByChatId = asNullableString(value.delegatedByChatId);

  return {
    ...(delegatedByChatId ? { delegatedByChatId } : {}),
    branchedFrom:
      branchChatId && branchMessageId
        ? { chatId: branchChatId, messageId: branchMessageId }
        : null,
    createdAt,
    deletedAt: asNullableString(value.deletedAt),
    id,
    messageCount:
      typeof value.messageCount === "number" &&
      Number.isInteger(value.messageCount) &&
      value.messageCount >= 0
        ? value.messageCount
        : 0,
    model: model || project.model,
    modelSpeed: normalizeModelSpeed(value.modelSpeed),
    // `agentMode` is the retired Plan/Build switch the old Standard mode
    // depended on.
    permissionMode: normalizeChatPermissionMode(
      value.permissionMode,
      value.agentMode,
      legacyPermissionMode,
    ),
    pinned: value.pinned === true,
    projectId: project.id,
    provider,
    reasoningEffort: normalizeReasoningEffort(value.reasoningEffort),
    remoteConversationId: asNullableString(remote.remoteConversationId),
    remoteConversationModel: asNullableString(remote.remoteConversationModel),
    remoteConversationModelSpeed: remoteModelSpeed
      ? normalizeModelSpeed(remoteModelSpeed)
      : null,
    remoteConversationProjectPath: asNullableString(
      remote.remoteConversationProjectPath,
    ),
    sparklesPalette: normalizeSparklesPaletteName(value.sparklesPalette),
    title: asString(value.title).trim() || "New chat",
    updatedAt: asNullableString(value.updatedAt) ?? createdAt,
  };
};

/**
 * Saved prompts, dropping anything without an id or prompt text.
 * @param {unknown} value
 * @returns {SavedPrompt[]}
 */
const normalizeSavedPrompts = (value) => {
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
const normalizeSettings = (value) => {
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
    sshHosts: normalizeSshHosts(raw.sshHosts),
  };

  return normalizeDefaultModelSettings(settings);
};

/**
 * The SSH hosts the user added: each with a unique id and a target; the
 * local host's id is never one of them.
 * @param {unknown} value
 * @returns {AppSettings["sshHosts"]}
 */
export const normalizeSshHosts = (value) => {
  const seen = new Set([LOCAL_HOST_ID]);
  /** @type {AppSettings["sshHosts"]} */
  const hosts = [];
  for (const raw of Array.isArray(value) ? value : []) {
    if (!isRecord(raw)) continue;
    const id = asString(raw.id).trim();
    const target = asString(raw.target).trim();
    if (!id || !target || seen.has(id)) continue;
    seen.add(id);
    // A saved `hostCommand` (from when an SSH host could name its own
    // dream-host) is dropped: Dream installs and runs its own.
    hosts.push({
      id,
      label: asString(raw.label).trim() || target,
      target,
    });
  }
  return hosts;
};

// ── Invariants shared with the store ──────────────────────────────────

/**
 * @param {ProjectConfig[]} projects
 * @param {string | null} activeProjectId
 * @returns {string | null}
 */
export const ensureActiveProject = (projects, activeProjectId) => {
  if (
    activeProjectId &&
    projects.some((project) => project.id === activeProjectId)
  ) {
    return activeProjectId;
  }

  return projects[0]?.id ?? null;
};

/**
 * @param {ChatConfig[]} chats
 * @param {string} projectId
 * @param {string | null} activeChatId
 * @returns {string | null}
 */
export const ensureActiveChatForProject = (chats, projectId, activeChatId) => {
  const projectChats = chats.filter(
    (chat) => chat.projectId === projectId && chat.deletedAt === null,
  );
  if (activeChatId && projectChats.some((chat) => chat.id === activeChatId)) {
    return activeChatId;
  }

  return projectChats[0]?.id ?? null;
};

/**
 * Chats by the project they belong to, in their order: what the per-project
 * rules below read, built once instead of filtering every chat per project.
 * @template {{ projectId: string }} T
 * @param {readonly T[]} chats
 * @returns {Map<string, T[]>}
 */
export const chatsByProjectOf = (chats) => {
  /** @type {Map<string, T[]>} */
  const byProject = new Map();
  for (const chat of chats) {
    const list = byProject.get(chat.projectId);
    if (list) list.push(chat);
    else byProject.set(chat.projectId, [chat]);
  }
  return byProject;
};

/**
 * A project's UI must only name chats that exist and are not deleted: the
 * active chat falls back to the first live chat, open chats are trimmed to
 * live ones (and to the active chat alone outside multi-chat), and column
 * widths follow the open chats.
 * @param {ChatConfig[]} chats
 * @param {string} projectId
 * @param {ProjectUiState} ui
 * @param {string | null} [preferredActiveChatId]
 * @returns {ProjectUiState}
 */
export const sanitizeProjectUiForChats = (
  chats,
  projectId,
  ui,
  preferredActiveChatId = ui.activeChatId,
) => {
  const projectChats = chats.filter(
    (chat) => chat.projectId === projectId && chat.deletedAt === null,
  );
  const availableChatIds = new Set(projectChats.map((chat) => chat.id));
  const activeChatId =
    preferredActiveChatId && availableChatIds.has(preferredActiveChatId)
      ? preferredActiveChatId
      : (projectChats[0]?.id ?? null);
  const openChatIds = ui.openChatIds.filter((chatId) =>
    availableChatIds.has(chatId),
  );

  const nextOpenChatIds = ui.multiChat ? openChatIds : [];
  if (activeChatId) {
    if (ui.multiChat) {
      if (!nextOpenChatIds.includes(activeChatId)) {
        nextOpenChatIds.push(activeChatId);
      }
    } else {
      nextOpenChatIds.splice(0, nextOpenChatIds.length, activeChatId);
    }
  }

  const openChatIdSet = new Set(nextOpenChatIds);
  const chatColumnWidths = Object.fromEntries(
    Object.entries(ui.chatColumnWidths).filter(
      ([chatId, width]) =>
        openChatIdSet.has(chatId) && Number.isFinite(width) && width > 0,
    ),
  );

  return {
    ...ui,
    activeChatId,
    multiChat: ui.multiChat === true,
    openChatIds: nextOpenChatIds,
    chatColumnWidths,
  };
};

/**
 * @param {ProjectConfig} project
 * @param {Partial<Pick<ChatConfig, "model" | "modelSpeed" | "permissionMode" | "provider" | "reasoningEffort" | "title">>} [overrides]
 * @returns {ChatConfig}
 */
export const createChatConfig = (project, overrides) => {
  const timestamp = new Date().toISOString();

  return {
    branchedFrom: null,
    createdAt: timestamp,
    deletedAt: null,
    id: crypto.randomUUID(),
    messageCount: 0,
    model: overrides?.model ?? project.model,
    modelSpeed: overrides?.modelSpeed ?? project.modelSpeed,
    permissionMode: overrides?.permissionMode ?? "full-access",
    pinned: false,
    projectId: project.id,
    provider: overrides?.provider ?? project.provider,
    reasoningEffort:
      overrides && "reasoningEffort" in overrides
        ? (overrides.reasoningEffort ?? null)
        : project.reasoningEffort,
    remoteConversationId: null,
    remoteConversationModel: null,
    remoteConversationModelSpeed: null,
    remoteConversationProjectPath: null,
    sparklesPalette: DEFAULT_SPARKLES_PALETTE,
    title: overrides?.title?.trim() || "New chat",
    updatedAt: timestamp,
  };
};

/**
 * The chat a project gets when it has none: the workspace default model,
 * speed, provider and reasoning effort (the project's own when no default
 * model is set) and the default permission mode. Both processes create
 * default chats through this, so every "new chat" looks the same.
 * @param {ProjectConfig} project
 * @param {AppSettings} settings
 * @param {Partial<Pick<ChatConfig, "title">>} [overrides]
 * @returns {ChatConfig}
 */
export const createDefaultChatConfig = (project, settings, overrides) => {
  // A Bot's chats start on the Bot's model, which its Project carries.
  const selection =
    project.standalone?.kind === "bot"
      ? { ...getDefaultModelSelection(settings), model: "" }
      : getDefaultModelSelection(settings);
  return createChatConfig(project, {
    model: selection.model || project.model,
    modelSpeed: selection.model ? selection.modelSpeed : project.modelSpeed,
    permissionMode: settings.defaultPermissionMode,
    provider: selection.model ? selection.provider : project.provider,
    reasoningEffort: selection.model
      ? selection.reasoningEffort
      : project.reasoningEffort,
    title: overrides?.title,
  });
};

// ── Decode ────────────────────────────────────────────────────────────

/**
 * Open projects deduplicated by id and by directory; closed projects also
 * yield to any open project with the same id or directory.
 * @param {unknown} rawOpen
 * @param {unknown} rawClosed
 * @param {AppSettings} settings
 * @returns {{ projects: ProjectConfig[], closedProjects: ProjectConfig[] }}
 */
/**
 * @param {unknown} rawOpen
 * @param {unknown} rawClosed
 * @param {AppSettings} settings
 * @param {ReadonlySet<unknown>} [kept] rows already decoded, kept as they are
 */
const decodeProjects = (rawOpen, rawClosed, settings, kept) => {
  const seenIds = new Set();
  const seenPathKeys = new Set();
  /** @type {ProjectConfig[]} */
  const projects = [];
  /** @type {ProjectConfig[]} */
  const closedProjects = [];

  for (const [list, target] of [
    [rawOpen, projects],
    [rawClosed, closedProjects],
  ]) {
    for (const raw of Array.isArray(list) ? list : []) {
      const project = kept?.has(raw)
        ? /** @type {ProjectConfig} */ (raw)
        : normalizeProject(raw, settings);
      if (!project) {
        continue;
      }

      // A path is unique on its host; two hosts can each have /home/me/app.
      const pathKey = projectDirectoryKey(
        project.path,
        getProjectHostId(project),
      );
      if (seenIds.has(project.id) || seenPathKeys.has(pathKey)) {
        continue;
      }

      seenIds.add(project.id);
      seenPathKeys.add(pathKey);
      /** @type {ProjectConfig[]} */ (target).push(project);
    }
  }

  return { projects, closedProjects };
};

/**
 * Validates raw projects and chats: invalid entries dropped, projects
 * deduplicated by id and by directory per host, chats deduplicated by id and
 * dropped when their project is not among the decoded ones. Enforces no
 * invariant: an open project may come back without a chat. The renderer's
 * workspace document settles the result; `decodePersistedState` repairs it.
 *
 * Rows in `kept` are ones the caller already holds decoded (the workspace
 * document's own): they come back as the same objects, not decoded again,
 * though they are still deduplicated and a chat still goes with its
 * project. Decoding a decoded row would give an equal one, so the result
 * is the same either way; only the cost and the identity differ.
 * @param {{ projects?: unknown, closedProjects?: unknown, chats?: unknown }} raw
 * @param {AppSettings} settings
 * @param {ChatPermissionMode} [legacyPermissionMode]
 * @param {ReadonlySet<unknown>} [kept]
 * @returns {{ projects: ProjectConfig[], closedProjects: ProjectConfig[], chats: ChatConfig[] }}
 */
export const decodeCatalogEntries = (
  raw,
  settings,
  legacyPermissionMode = "ask",
  kept = undefined,
) => {
  const { projects, closedProjects } = decodeProjects(
    raw.projects,
    raw.closedProjects,
    settings,
    kept,
  );
  const projectsById = new Map(
    [...projects, ...closedProjects].map((project) => [project.id, project]),
  );

  /** @type {ChatConfig[]} */
  const chats = [];
  const seenChatIds = new Set();
  for (const rawChat of Array.isArray(raw.chats) ? raw.chats : []) {
    const chat = kept?.has(rawChat)
      ? projectsById.has(/** @type {ChatConfig} */ (rawChat).projectId)
        ? /** @type {ChatConfig} */ (rawChat)
        : null
      : normalizeChat(rawChat, projectsById, legacyPermissionMode);
    if (!chat || seenChatIds.has(chat.id)) {
      continue;
    }
    seenChatIds.add(chat.id);
    chats.push(chat);
  }

  return { projects, closedProjects, chats };
};

/**
 * Repairs anything shaped like persisted state into a valid
 * `PersistedIdeState`: defaults for every missing field, retired field names
 * understood, invalid entries dropped, and the project/chat invariants
 * enforced (every open project has a live chat, the active chat exists,
 * open chats exist). Runs once, on load, in the main process.
 * @param {unknown} raw
 * @returns {PersistedIdeState}
 */
export const decodePersistedState = (raw) => {
  if (!isRecord(raw)) {
    return createEmptyPersistedState();
  }

  const rawSettings = asRecord(raw.settings);
  const settings = normalizeSettings(rawSettings);
  // Chats saved before permission modes existed inherit the retired
  // auto-accept switch; an unknown value is never a grant.
  /** @type {ChatPermissionMode} */
  const legacyPermissionMode =
    rawSettings.autoAcceptPermissions === true ? "full-access" : "ask";

  const { projects, closedProjects, chats } = decodeCatalogEntries(
    raw,
    settings,
    legacyPermissionMode,
  );
  const allProjects = [...projects, ...closedProjects];

  // Every open project has at least one chat to show.
  const projectIdsWithChats = new Set(chats.map((chat) => chat.projectId));
  for (const project of projects) {
    if (!projectIdsWithChats.has(project.id)) {
      chats.push(createDefaultChatConfig(project, settings));
      projectIdsWithChats.add(project.id);
    }
  }

  // Transcripts arrive only with a legacy blob; relational loads omit them
  // and a chat loads its messages when its panel first opens. A chat known
  // to have no messages gets an empty loaded entry so nothing is fetched.
  const rawMessages = asRecord(raw.messagesByChatId);
  /** @type {Record<string, UIMessage[]>} */
  const messagesByChatId = {};
  for (const chat of chats) {
    const messages = rawMessages[chat.id];
    if (Array.isArray(messages)) {
      messagesByChatId[chat.id] = /** @type {UIMessage[]} */ (messages);
      chat.messageCount = messages.length;
    } else if (chat.messageCount === 0) {
      messagesByChatId[chat.id] = [];
    }
  }

  /** @param {ProjectConfig} project */
  const applyInvariants = (project) => ({
    ...project,
    ui: sanitizeProjectUiForChats(chats, project.id, project.ui),
  });
  const projectsWithUi = projects.map(applyInvariants);
  const closedProjectsWithUi = closedProjects.map(applyInvariants);

  const knownProjectIds = new Set(allProjects.map((project) => project.id));
  const browserTabsByProject = normalizeBrowserTabsByProject(
    raw.browserTabsByProject,
    knownProjectIds,
  );

  return {
    ...plainPersistedFieldsOf(raw),
    activeProjectId: ensureActiveProject(
      projectsWithUi,
      asNullableString(raw.activeProjectId),
    ),
    savedPrompts: normalizeSavedPrompts(raw.savedPrompts),
    activeBrowserTabIdByProject: normalizeActiveBrowserTabIds(
      raw.activeBrowserTabIdByProject,
      browserTabsByProject,
    ),
    browserTabsByProject,
    chats,
    closedProjects: closedProjectsWithUi,
    messagesByChatId,
    projects: projectsWithUi,
    settings,
  };
};

// ── Encode ────────────────────────────────────────────────────────────

/**
 * Trims live state down to what deserves to be saved. Chats survive when
 * they have messages, are pinned, are soft-deleted, or are the chat currently
 * open for their project (so a fresh chat survives a restart); other empty
 * drafts are dropped. Chats and browser tabs of unknown projects are dropped.
 * A transcript key is kept only when the renderer has it loaded, so a
 * metadata-only save never erases lazily loaded rows.
 * @param {PersistedIdeState} state
 * @returns {PersistedIdeState}
 */
export const encodePersistedState = (state) => {
  const settings = normalizeSettings(state.settings);
  const { projects, closedProjects } = decodeProjects(
    state.projects,
    state.closedProjects,
    settings,
  );
  const allProjects = [...projects, ...closedProjects];
  const knownProjectIds = new Set(allProjects.map((project) => project.id));
  const activeChatIdByProject = new Map(
    allProjects.map((project) => [project.id, project.ui.activeChatId]),
  );
  const messagesByChatId = asRecord(state.messagesByChatId);

  const chats = (Array.isArray(state.chats) ? state.chats : []).filter(
    (chat) => {
      if (!isRecord(chat) || typeof chat.id !== "string" || !chat.id.trim()) {
        return false;
      }
      if (!knownProjectIds.has(chat.projectId)) {
        return false;
      }
      if (chat.deletedAt !== null) {
        return true;
      }

      const loadedMessages = messagesByChatId[chat.id];
      const messageCount = Array.isArray(loadedMessages)
        ? loadedMessages.length
        : (chat.messageCount ?? 0);
      if (messageCount > 0 || chat.pinned) {
        return true;
      }

      return activeChatIdByProject.get(chat.projectId) === chat.id;
    },
  );

  /** @type {Record<string, UIMessage[]>} */
  const persistedMessagesByChatId = {};
  for (const chat of chats) {
    if (Object.hasOwn(messagesByChatId, chat.id)) {
      persistedMessagesByChatId[chat.id] = /** @type {UIMessage[]} */ (
        messagesByChatId[chat.id]
      );
    }
  }

  const chatsByProject = chatsByProjectOf(chats);
  /** @param {ProjectConfig} project */
  const sanitizeProject = (project) => ({
    ...project,
    ui: sanitizeProjectUiForChats(
      chatsByProject.get(project.id) ?? [],
      project.id,
      project.ui,
    ),
  });
  const persistedProjects = projects.map(sanitizeProject);
  const persistedClosedProjects = closedProjects.map(sanitizeProject);

  const browserTabsByProject = normalizeBrowserTabsByProject(
    state.browserTabsByProject,
    knownProjectIds,
  );

  return {
    ...plainPersistedFieldsOf(state),
    activeProjectId: ensureActiveProject(
      persistedProjects,
      state.activeProjectId,
    ),
    savedPrompts: normalizeSavedPrompts(state.savedPrompts),
    activeBrowserTabIdByProject: normalizeActiveBrowserTabIds(
      state.activeBrowserTabIdByProject,
      browserTabsByProject,
    ),
    browserTabsByProject,
    chats,
    closedProjects: persistedClosedProjects,
    messagesByChatId: persistedMessagesByChatId,
    projects: persistedProjects,
    settings,
  };
};

// ── Rows ──────────────────────────────────────────────────────────────
//
// Projects and chats are stored as a few columns plus a JSON `metadata`
// blob. The row mappers are deliberately dumb: they move fields between the
// two shapes and tolerate junk, and leave repair to decodePersistedState.

/**
 * A Project's or chat's App data, `{ app }`, when it carries any: JSON each
 * client keeps under its own key, which the Host stores and returns as it
 * is. Absent otherwise, so a writer that never sends it leaves what is
 * stored (host/catalog-store.js merges it a key at a time). Decoding drops
 * it: Dream's own views keep none, and so never write another client's.
 * @param {unknown} source
 * @returns {{ app?: UnknownRecord }}
 */
const appDataOf = (source) =>
  isRecord(source) && isRecord(source.app) ? { app: source.app } : {};

/** The host id of the machine Dream's window runs on. */
export const LOCAL_HOST_ID = "local";

/**
 * The host a (raw or decoded) project lives on.
 * @param {unknown} project
 * @returns {string}
 */
export function getProjectHostId(project) {
  const hostId = isRecord(project) ? project.hostId : null;
  return typeof hostId === "string" && hostId.trim()
    ? hostId.trim()
    : LOCAL_HOST_ID;
}

/** A directory is unique within its Host.
 * @param {string} path
 * @param {string} [hostId]
 */
export const projectDirectoryKey = (path, hostId = LOCAL_HOST_ID) =>
  `${hostId}\u0000${normalizeProjectPathKey(path)}`;

/**
 * A project's catalog row: what its host owns and every client sees.
 * @typedef {object} ProjectCatalogRow
 * @property {string} id
 * @property {string} path
 * @property {string} normalizedPath
 * @property {string} name
 * @property {UnknownRecord} metadata
 */

/**
 * A project's workspace row: one client's view of a project on some host.
 * @typedef {object} ProjectWorkspaceRow
 * @property {string} hostId
 * @property {string} projectId
 * @property {"open" | "closed"} status
 * @property {number} sortOrder
 * @property {ProjectUiState} ui
 * @property {string | null} lastUsedAt
 * @property {UnknownRecord} snapshot the project's catalog fields, cached
 */

/**
 * @param {ProjectConfig} project
 * @returns {ProjectCatalogRow}
 */
export const projectToCatalogRow = (project) => {
  const path = asString(project.path);

  return {
    id: project.id,
    path,
    normalizedPath: normalizeProjectPathKey(path),
    name: asString(project.name).trim() || getProjectName(path),
    metadata: {
      browser: { url: asString(project.browserUrl) },
      icon: isRecord(project.icon) ? project.icon : null,
      modelSelection: {
        model: asString(project.model),
        modelSpeed: asString(project.modelSpeed, "standard"),
        provider: asString(project.provider, "openai"),
        reasoningEffort: asNullableString(project.reasoningEffort),
      },
      runCommand: asString(project.runCommand, "pnpm dev"),
      worktree: isRecord(project.worktree) ? project.worktree : null,
      standalone: isRecord(project.standalone) ? project.standalone : null,
      ...appDataOf(project),
    },
  };
};

/**
 * @param {ProjectConfig} project
 * @param {"open" | "closed"} status
 * @param {number} sortOrder
 * @returns {ProjectWorkspaceRow}
 */
export const projectToWorkspaceRow = (project, status, sortOrder) => {
  const hostId = getProjectHostId(project);
  const catalog = projectToCatalogRow(project);
  return {
    hostId,
    projectId: project.id,
    status,
    sortOrder,
    ui: normalizeProjectUi(project.ui),
    lastUsedAt: asTimestamp(project.lastUsedAt),
    snapshot: projectFromRow(catalog),
  };
};

/**
 * The workspace rows a state describes: its open projects, then its closed
 * ones, numbered in that order, each project once. The one rule for which
 * row a project gets and where it sits; the renderer diffs these rows
 * against what is stored (store/workspace-save.ts), and the legacy import
 * writes them for a database that has none.
 * @param {{ projects?: unknown, closedProjects?: unknown }} state
 * @returns {ProjectWorkspaceRow[]}
 */
export const workspaceRowsOf = (state) => {
  /** @type {ProjectWorkspaceRow[]} */
  const rows = [];
  const seen = new Set();
  for (const [status, projects] of /** @type {const} */ ([
    ["open", state.projects],
    ["closed", state.closedProjects],
  ])) {
    for (const project of Array.isArray(projects) ? projects : []) {
      if (
        !isRecord(project) ||
        typeof project.id !== "string" ||
        !project.id.trim() ||
        seen.has(project.id)
      ) {
        continue;
      }
      seen.add(project.id);
      rows.push(
        projectToWorkspaceRow(
          /** @type {ProjectConfig} */ (/** @type {unknown} */ (project)),
          status,
          rows.length,
        ),
      );
    }
  }
  return rows;
};

/**
 * The raw project a catalog row describes, for decodePersistedState. The
 * workspace fields (`ui`, `lastUsedAt`) come from the client's workspace
 * row when there is one; rows written before the split carry them in
 * metadata, which is the fallback.
 * @param {{ id: unknown, path: unknown, name: unknown, metadata: unknown }} row
 * @param {{ ui?: unknown, lastUsedAt?: unknown, hostId?: unknown } | null} [workspace]
 * @returns {UnknownRecord}
 */
export const projectFromRow = (row, workspace = null) => {
  const metadata = asRecord(row.metadata);
  const modelSelection = asRecord(metadata.modelSelection);
  const hostId = getProjectHostId(workspace);

  return {
    ...(hostId === LOCAL_HOST_ID ? {} : { hostId }),
    browserUrl: asRecord(metadata.browser).url,
    icon: metadata.icon,
    id: row.id,
    lastUsedAt: workspace ? workspace.lastUsedAt : metadata.lastUsedAt,
    model: modelSelection.model,
    modelSpeed: modelSelection.modelSpeed,
    name: row.name,
    path: row.path,
    provider: modelSelection.provider,
    reasoningEffort: modelSelection.reasoningEffort,
    runCommand: metadata.runCommand,
    ui: workspace ? workspace.ui : metadata.ui,
    worktree: metadata.worktree,
    standalone: metadata.standalone,
    ...appDataOf(metadata),
  };
};

/**
 * A client's workspace and one host's catalog, as one raw state for
 * decodePersistedState. Catalog projects the workspace has open are open,
 * in workspace order; every other catalog project is closed (including ones
 * another client created). Workspace entries of that host whose project the
 * catalog no longer has are dropped. Each project is stamped with the host.
 *
 * Other hosts' entries are not this merge's business, except those of
 * `snapshotHostIds`: hosts whose catalog has not loaded yet (an SSH host
 * still connecting). Their projects come from the snapshot their workspace
 * row cached, as last seen, so their tabs show before the host is back;
 * its catalog replaces them when it loads. They have no chats until then.
 * Open projects of every host are in one workspace order.
 * @param {{
 *   workspace: UnknownRecord & { workspaceProjects?: unknown },
 *   catalog: { projects?: unknown, chats?: unknown },
 *   hostId?: string,
 *   snapshotHostIds?: string[],
 * }} parts
 *   `workspace`: the client's state (config fields, saved prompts) and its
 *   `workspaceProjects` rows; `catalog.projects` are raw projects (as from
 *   projectFromRow, without workspace fields) and `catalog.chats` raw chats.
 * @returns {UnknownRecord}
 */
export const mergeWorkspaceAndCatalog = ({
  workspace,
  catalog,
  hostId = LOCAL_HOST_ID,
  snapshotHostIds = [],
}) => {
  const entries = new Map();
  for (const entry of Array.isArray(workspace.workspaceProjects)
    ? workspace.workspaceProjects
    : []) {
    if (
      isRecord(entry) &&
      typeof entry.projectId === "string" &&
      getProjectHostId(entry) === hostId
    ) {
      entries.set(entry.projectId, entry);
    }
  }

  /** @type {{ project: UnknownRecord, sortOrder: number }[]} */
  const open = [];
  /** @type {{ project: UnknownRecord, sortOrder: number }[]} */
  const closed = [];
  for (const raw of Array.isArray(catalog.projects) ? catalog.projects : []) {
    if (!isRecord(raw) || typeof raw.id !== "string") continue;
    const entry = entries.get(raw.id);
    const project = {
      ...raw,
      ...(hostId === LOCAL_HOST_ID ? {} : { hostId }),
      lastUsedAt: entry ? entry.lastUsedAt : raw.lastUsedAt,
      ui: entry ? entry.ui : raw.ui,
    };
    const sortOrder =
      typeof entry?.sortOrder === "number" ? entry.sortOrder : Infinity;
    (entry?.status === "open" ? open : closed).push({ project, sortOrder });
  }

  const snapshotHosts = new Set(
    snapshotHostIds.filter((id) => id !== hostId && id !== LOCAL_HOST_ID),
  );
  for (const entry of Array.isArray(workspace.workspaceProjects)
    ? workspace.workspaceProjects
    : []) {
    if (!isRecord(entry) || typeof entry.projectId !== "string") continue;
    const entryHostId = getProjectHostId(entry);
    if (!snapshotHosts.has(entryHostId)) continue;
    const snapshot = asRecord(entry.snapshot);
    // A row without a cached path has nothing to show.
    if (typeof snapshot.path !== "string" || !snapshot.path.trim()) continue;
    const project = {
      ...snapshot,
      hostId: entryHostId,
      id: entry.projectId,
      lastUsedAt: entry.lastUsedAt,
      ui: entry.ui,
    };
    const sortOrder =
      typeof entry.sortOrder === "number" ? entry.sortOrder : Infinity;
    (entry.status === "open" ? open : closed).push({ project, sortOrder });
  }
  /**
   * @param {{ sortOrder: number }} a
   * @param {{ sortOrder: number }} b
   */
  const bySortOrder = (a, b) => a.sortOrder - b.sortOrder;

  const { workspaceProjects: _entries, ...rest } = workspace;
  return {
    ...rest,
    chats: Array.isArray(catalog.chats) ? catalog.chats : [],
    closedProjects: closed.sort(bySortOrder).map((item) => item.project),
    messagesByChatId: {},
    projects: open.sort(bySortOrder).map((item) => item.project),
  };
};

/**
 * @typedef {object} ChatRow
 * @property {string} id
 * @property {string} projectId
 * @property {string} title
 * @property {UnknownRecord} metadata
 * @property {string | null} createdAt
 * @property {string | null} updatedAt
 * @property {string | null} deletedAt
 */

/**
 * @param {ChatConfig} chat
 * @returns {ChatRow}
 */
export const chatToRow = (chat) => {
  const branchedFrom = asRecord(chat.branchedFrom);
  const branchChatId = asNullableString(branchedFrom.chatId);
  const branchMessageId = asNullableString(branchedFrom.messageId);

  return {
    id: chat.id,
    projectId: chat.projectId,
    title: asString(chat.title).trim() || "New chat",
    createdAt: asNullableString(chat.createdAt),
    updatedAt: asNullableString(chat.updatedAt),
    deletedAt: asNullableString(chat.deletedAt),
    metadata: {
      branchedFrom:
        branchChatId && branchMessageId
          ? { chatId: branchChatId, messageId: branchMessageId }
          : null,
      messageCount:
        Number.isInteger(chat.messageCount) && chat.messageCount >= 0
          ? chat.messageCount
          : 0,
      modelSelection: {
        model: asString(chat.model),
        modelSpeed: asString(chat.modelSpeed, "standard"),
        provider: asString(chat.provider, "openai"),
        reasoningEffort: asNullableString(chat.reasoningEffort),
      },
      permissions: {
        mode: normalizeChatPermissionMode(
          chat.permissionMode,
          /** @type {UnknownRecord} */ (/** @type {unknown} */ (chat))
            .agentMode,
        ),
      },
      pinned: chat.pinned === true,
      remoteConversation: {
        id: asNullableString(chat.remoteConversationId),
        model: asNullableString(chat.remoteConversationModel),
        modelSpeed: asNullableString(chat.remoteConversationModelSpeed),
        projectPath: asNullableString(chat.remoteConversationProjectPath),
      },
      sparklesPalette: normalizeSparklesPaletteName(chat.sparklesPalette),
      ...appDataOf(chat),
    },
  };
};

/**
 * The raw chat a row describes, for decodePersistedState. `messageCount` is
 * the live count from the messages table when the caller supplies it.
 * @param {{ id: unknown, project_id: unknown, title: unknown, metadata: unknown, created_at: unknown, updated_at: unknown, deleted_at: unknown, message_count?: unknown, parent_chat_id?: unknown }} row
 * @returns {UnknownRecord}
 */
export const chatFromRow = (row) => {
  const metadata = asRecord(row.metadata);
  const modelSelection = asRecord(metadata.modelSelection);
  const remoteConversation = asRecord(metadata.remoteConversation);

  return {
    // The retired Plan/Build switch, kept so an old Standard mode reads right.
    agentMode: modelSelection.agentMode,
    branchedFrom: metadata.branchedFrom,
    ...(typeof row.parent_chat_id === "string"
      ? { delegatedByChatId: row.parent_chat_id }
      : {}),
    createdAt: row.created_at,
    deletedAt: row.deleted_at,
    id: row.id,
    messageCount:
      typeof row.message_count === "number"
        ? row.message_count
        : metadata.messageCount,
    model: modelSelection.model,
    modelSpeed: modelSelection.modelSpeed,
    permissionMode: asRecord(metadata.permissions).mode,
    pinned: metadata.pinned,
    projectId: row.project_id,
    provider: modelSelection.provider,
    reasoningEffort: modelSelection.reasoningEffort,
    remoteConversationId: remoteConversation.id,
    remoteConversationModel: remoteConversation.model,
    remoteConversationModelSpeed: remoteConversation.modelSpeed,
    remoteConversationProjectPath: remoteConversation.projectPath,
    sparklesPalette: metadata.sparklesPalette,
    title: row.title,
    updatedAt: row.updated_at,
    ...appDataOf(metadata),
  };
};

const SETTINGS_CONFIG_PREFIX = "settings.";

/**
 * The top-level fields and settings as `config` rows: one key per value,
 * settings under `settings.<name>`.
 * @param {PersistedIdeState} state
 * @returns {Record<string, unknown>}
 */
export const stateToConfig = (state) => {
  /** @type {Record<string, unknown>} */
  const config = {
    ...plainPersistedFieldsOf(state),
    activeProjectId: asNullableString(state.activeProjectId),
    browserTabsByProject: asRecord(state.browserTabsByProject),
    activeBrowserTabIdByProject: asRecord(state.activeBrowserTabIdByProject),
  };
  for (const [key, value] of Object.entries(asRecord(state.settings))) {
    config[`${SETTINGS_CONFIG_PREFIX}${key}`] = value;
  }

  return config;
};

/**
 * The raw top-level fields and settings the `config` rows describe, for
 * decodePersistedState. A key that is absent stays absent, which is how a
 * profile from before a setting existed is told apart from a stored `null`.
 * @param {Record<string, unknown>} config
 * @returns {UnknownRecord}
 */
export const stateFromConfig = (config) => {
  /** @type {UnknownRecord} */
  const settings = {};
  for (const [key, value] of Object.entries(config)) {
    if (key.startsWith(SETTINGS_CONFIG_PREFIX)) {
      settings[key.slice(SETTINGS_CONFIG_PREFIX.length)] = value;
    }
  }

  return {
    ...Object.fromEntries(
      PLAIN_PERSISTED_FIELD_NAMES.map((name) => [name, config[name]]),
    ),
    activeProjectId: config.activeProjectId,
    browserTabsByProject: config.browserTabsByProject,
    activeBrowserTabIdByProject: config.activeBrowserTabIdByProject,
    settings,
  };
};
