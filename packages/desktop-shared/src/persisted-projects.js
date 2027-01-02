// @ts-check
import {
  createChatConfig,
  getProjectName,
  normalizeProjectPathKey,
} from "@dream/protocol/catalog-entries.js";
import { normalizeChatPermissionMode } from "@dream/protocol/chat-permissions.js";
import {
  getDefaultModelSelection,
  getPreferredDefaultModel,
  normalizeModelIdFor,
  normalizeModelSpeed,
  normalizeReasoningEffort,
} from "@dream/protocol/model-selection.js";
import { projectKindOf } from "@dream/protocol/project-kinds.js";
import { normalizeSparklesPaletteName } from "@dream/protocol/sparkles-palettes.js";
import {
  asBoolean,
  asIdList,
  asNullableString,
  asRecord,
  asString,
  asTimestamp,
  DEFAULT_PANEL_SIZES,
  DEFAULT_PROJECT_UI,
  decodeProvider,
  isRecord,
  RETIRED_CURSOR_PROVIDER,
} from "./persisted-fields.js";
import { BOT_KIND, DESKTOP_VIEWS, IMAGE_KIND } from "./views.js";

/** @typedef {import("./workspace.js").AppSettings} AppSettings */
/** @typedef {import("./workspace.js").ChatConfig} ChatConfig */
/** @typedef {import("./workspace.js").ChatPermissionMode} ChatPermissionMode */
/** @typedef {import("./workspace.js").PanelSizes} PanelSizes */
/** @typedef {import("./workspace.js").ProjectConfig} ProjectConfig */
/** @typedef {import("./workspace.js").ProjectReference} ProjectReference */
/** @typedef {import("./workspace.js").ProjectUiState} ProjectUiState */
/** @typedef {import("./workspace.js").ProjectWorktreeInfo} ProjectWorktreeInfo */
/** @typedef {import("./workspace.js").ProjectStandaloneInfo} ProjectStandaloneInfo */
/** @typedef {import("./workspace.js").RightPanelView} RightPanelView */
/** @typedef {import("./workspace.js").StashFile} StashFile */
/** @typedef {import("./workspace.js").StashItem} StashItem */
/** @typedef {Record<string, unknown>} UnknownRecord */

/**
 * @param {unknown} value
 * @returns {value is RightPanelView}
 */
const isRightPanelView = (value) =>
  value === "browser" ||
  value === "explorer" ||
  value === "terminal" ||
  value === "stash" ||
  value === "git";

/**
 * The saved right-panel view, or the default. The changes view became a tab
 * of the Git view and the pull request view was removed, so a saved
 * "pull-requests" or "changes" opens Git (whose first tab is the changes).
 *
 * @param {unknown} value
 * @returns {RightPanelView}
 */
const normalizeRightPanelView = (value) => {
  if (value === "pull-requests" || value === "changes") {
    return "git";
  }
  return isRightPanelView(value) ? value : DEFAULT_PROJECT_UI.rightPanelView;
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
 * A blob URL dies with its window, so only files read into data URLs are kept.
 * @param {unknown} value
 * @returns {StashFile[]}
 */
const normalizeStashFiles = (value) =>
  (Array.isArray(value) ? value : []).flatMap((file) =>
    isRecord(file) &&
    typeof file.id === "string" &&
    typeof file.mediaType === "string" &&
    typeof file.url === "string" &&
    file.url.startsWith("data:")
      ? [
          {
            ...(typeof file.filename === "string"
              ? { filename: file.filename }
              : {}),
            id: file.id,
            mediaType: file.mediaType,
            type: /** @type {const} */ ("file"),
            url: file.url,
          },
        ]
      : [],
  );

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
  const files = normalizeStashFiles(value.files);

  return {
    createdAt,
    ...(files.length > 0 ? { files } : {}),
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
    ...(typeof value.color === "string" && /^#[0-9a-f]{6}$/i.test(value.color)
      ? { color: value.color }
      : {}),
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
  return value.kind === BOT_KIND || value.kind === IMAGE_KIND
    ? { createdAt, kind: value.kind }
    : { createdAt, kind: "chat" };
};

/**
 * @param {unknown} value
 * @returns {ProjectUiState}
 */
export const normalizeProjectUi = (
  value,
  { defaultRightPanelOpen = DEFAULT_PROJECT_UI.rightPanelOpen } = {},
) => {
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
      asBoolean(panelVisibility.right, defaultRightPanelOpen),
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
export const normalizeProject = (value, settings) => {
  if (!isRecord(value)) {
    return null;
  }

  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!id) {
    return null;
  }
  // Dream decodes only its own views. A Project of a
  // client's own kind is left out rather than read as a standalone chat: a
  // host that does not filter by kind (one released before kinds) still
  // lists it, and a view that showed it would write it back as a chat.
  if (
    !DESKTOP_VIEWS.some((view) => view.kind === projectKindOf(value.standalone))
  ) {
    return null;
  }

  const path = asString(value.path);
  const provider = decodeProvider(value.provider);
  const rawModel = asString(value.model);
  const model = normalizeModelIdFor(provider, rawModel.trim());

  const standalone = normalizeProjectStandalone(value.standalone);

  return {
    id,
    // Only a project on another host says so; absent means the local host.
    icon: normalizeProjectIcon(value.icon),
    lastUsedAt: asTimestamp(value.lastUsedAt),
    name: asString(value.name).trim() || getProjectName(path),
    path,
    runCommand: asString(value.runCommand, "pnpm dev"),
    ...(typeof value.defaultChatPrompt === "string"
      ? { defaultChatPrompt: value.defaultChatPrompt }
      : {}),
    ...(value.useProjectModel === true ? { useProjectModel: true } : {}),
    ...(value.defaultPermissionMode != null
      ? {
          defaultPermissionMode: normalizeChatPermissionMode(
            value.defaultPermissionMode,
          ),
        }
      : {}),
    // `previewUrl` is the pre-browser-panel name for the same field.
    browserUrl: asString(value.browserUrl, asString(value.previewUrl)),
    provider,
    model: model || getPreferredDefaultModel(settings),
    modelSpeed: normalizeModelSpeed(value.modelSpeed),
    reasoningEffort: normalizeReasoningEffort(value.reasoningEffort),
    ui: normalizeProjectUi(value.ui, {
      defaultRightPanelOpen: !standalone,
    }),
    worktree: normalizeProjectWorktree(value.worktree),
    standalone,
  };
};

/**
 * @param {unknown} value
 * @param {Map<string, ProjectConfig>} projectsById
 * @param {ChatPermissionMode} legacyPermissionMode
 * @returns {ChatConfig | null}
 */
export const normalizeChat = (value, projectsById, legacyPermissionMode) => {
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
    ...(typeof value.chatPrompt === "string"
      ? { chatPrompt: value.chatPrompt }
      : {}),
    ...(delegatedByChatId ? { delegatedByChatId } : {}),
    ...(isRecord(value.schedule)
      ? {
          schedule: /** @type {ChatConfig["schedule"]} */ (
            /** @type {unknown} */ (value.schedule)
          ),
        }
      : {}),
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

// ── Invariants shared with the store ──────────────────────────────────

/**
 * @param {ProjectConfig[]} projects
 * @param {string | null} activeProjectId
 * @param {unknown} [appView]
 * @returns {string | null}
 */
export const ensureActiveProject = (projects, activeProjectId, appView) => {
  // The collection library and the bots' results are shown with nothing
  // selected, whatever else is open.
  if (activeProjectId === null && (appView === "imagine" || appView === "bots"))
    return null;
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
 * A new chat takes the project's explicit model and permission overrides
 * independently. The host supplies the remaining defaults. A project with
 * no host default can still use its saved model.
 * @param {ProjectConfig} project
 * @param {AppSettings} settings
 * @param {Partial<Pick<ChatConfig, "title">>} [overrides]
 * @returns {ChatConfig}
 */
export const createDefaultChatConfig = (project, settings, overrides) => {
  const selection =
    project.useProjectModel && project.model
      ? project
      : getDefaultModelSelection(settings);
  return createChatConfig(project, {
    model: selection.model || project.model,
    modelSpeed: selection.model ? selection.modelSpeed : project.modelSpeed,
    permissionMode:
      project.defaultPermissionMode ?? settings.defaultPermissionMode,
    provider: selection.model ? selection.provider : project.provider,
    reasoningEffort: selection.model
      ? selection.reasoningEffort
      : project.reasoningEffort,
    title: overrides?.title,
  });
};

/** A directory is unique within its Host.
 * @param {string} path
 */
export const projectDirectoryKey = normalizeProjectPathKey;
