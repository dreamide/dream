// @ts-check
// A Project and a chat as a Host's catalog keeps them and its clients see
// them. A client writes catalog rows (projectToCatalogRow, chatToRow) and
// the Host stores them; the Host reads its rows back as entries
// (projectFromRow, chatFromRow), which every client decodes. A row's
// `metadata` is JSON the Host keeps as it is, App data included.
//
// No Node built-ins, no DOM: a Host and every client run it unchanged.

import { normalizeChatPermissionMode } from "./chat-permissions.js";
import {
  DEFAULT_SPARKLES_PALETTE,
  normalizeSparklesPaletteName,
} from "./sparkles-palettes.js";

/** @typedef {Record<string, unknown>} UnknownRecord */
/** @typedef {import("./provider-capabilities.js").AiProvider} AiProvider */
/** @typedef {import("./model-selection.js").ModelSpeed} ModelSpeed */
/** @typedef {import("./model-selection.js").ReasoningEffort} ReasoningEffort */
/** @typedef {import("./chat-permissions.js").ChatPermissionMode} ChatPermissionMode */
/** @typedef {import("./sparkles-palettes.js").SparklesPaletteName} SparklesPaletteName */

/**
 * The catalog fields of a Project: what its Host keeps and every client
 * sees. A client adds its own (which Host, its view of it) around these.
 * @typedef {object} ProjectEntry
 * @property {string} id
 * @property {string} name
 * @property {string} path
 * @property {object | null} icon
 * @property {string} runCommand
 * @property {string} [defaultChatPrompt]
 * @property {boolean} [useProjectModel]
 * @property {ChatPermissionMode} [defaultPermissionMode]
 * @property {string} browserUrl
 * @property {AiProvider} provider
 * @property {string} model
 * @property {ModelSpeed} modelSpeed
 * @property {ReasoningEffort | null} reasoningEffort
 * @property {object | null} worktree
 * @property {object | null} standalone Set on a Project whose folder Dream
 *   made rather than one the user opened: a standalone chat's chat folder
 *   or a client's kind folder.
 * @property {UnknownRecord} [app] App data: JSON each client keeps under its
 *   own key, which the Host stores and returns as it is.
 */

/**
 * Where a branched chat came from.
 * @typedef {{ chatId: string, messageId: string }} ChatBranchPoint
 */

/**
 * A chat as the catalog shares it.
 * @typedef {object} ChatEntry
 * @property {string} [chatPrompt]
 * @property {ChatBranchPoint | null} branchedFrom
 * @property {string} [delegatedByChatId] The Chat that launched this
 *   delegated task, as reported by its Host.
 * @property {import("./types/schedules.js").ChatSchedule} [schedule] The
 *   schedule that started it. The Host's alone: a client's write never
 *   carries it.
 * @property {string} id
 * @property {number} messageCount
 * @property {ChatPermissionMode} permissionMode
 * @property {boolean} pinned
 * @property {string} projectId
 * @property {string} title
 * @property {AiProvider} provider
 * @property {string} model
 * @property {ModelSpeed} modelSpeed
 * @property {ReasoningEffort | null} reasoningEffort
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string | null} deletedAt
 * @property {string | null} remoteConversationId
 * @property {string | null} remoteConversationModel
 * @property {ModelSpeed | null} remoteConversationModelSpeed
 * @property {string | null} remoteConversationProjectPath
 * @property {SparklesPaletteName} sparklesPalette
 * @property {UnknownRecord} [app] App data: JSON each client keeps under its
 *   own key, which the Host stores and returns as it is.
 */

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
 * A Project's name when it has none of its own: its folder's.
 * @param {string} projectPath
 * @returns {string}
 */
export const getProjectName = (projectPath) =>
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

export const CHAT_PROMPT_LIMIT = 16_000;

/** Keep an explicit empty string when clearing a previously saved prompt.
 * @param {unknown} value
 */
export const normalizeChatPrompt = (value) => {
  if (typeof value !== "string" || !value.trim()) return "";
  if (value.length > CHAT_PROMPT_LIMIT)
    throw new Error(`Chat prompt exceeds ${CHAT_PROMPT_LIMIT} characters.`);
  return value;
};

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
 * @param {ProjectEntry} project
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
        ...(project.useProjectModel ? { useProjectModel: true } : {}),
        modelSpeed: asString(project.modelSpeed, "standard"),
        provider: asString(project.provider, "openai"),
        reasoningEffort: asNullableString(project.reasoningEffort),
      },
      runCommand: asString(project.runCommand, "pnpm dev"),
      ...(project.defaultPermissionMode
        ? { defaultPermissionMode: project.defaultPermissionMode }
        : {}),
      worktree: isRecord(project.worktree) ? project.worktree : null,
      standalone: isRecord(project.standalone) ? project.standalone : null,
      ...(project.defaultChatPrompt !== undefined
        ? { defaultChatPrompt: normalizeChatPrompt(project.defaultChatPrompt) }
        : {}),
      ...appDataOf(project),
    },
  };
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
    ...(modelSelection.useProjectModel === true
      ? { useProjectModel: true }
      : {}),
    ...(metadata.defaultPermissionMode != null
      ? {
          defaultPermissionMode: normalizeChatPermissionMode(
            metadata.defaultPermissionMode,
          ),
        }
      : {}),
    ui: workspace ? workspace.ui : metadata.ui,
    worktree: metadata.worktree,
    standalone: metadata.standalone,
    ...(typeof metadata.defaultChatPrompt === "string"
      ? { defaultChatPrompt: metadata.defaultChatPrompt }
      : {}),
    ...appDataOf(metadata),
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
 * @param {ChatEntry} chat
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
      ...(chat.chatPrompt !== undefined
        ? { chatPrompt: normalizeChatPrompt(chat.chatPrompt) }
        : {}),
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
    ...(typeof metadata.chatPrompt === "string"
      ? { chatPrompt: metadata.chatPrompt }
      : {}),
    ...(typeof row.parent_chat_id === "string"
      ? { delegatedByChatId: row.parent_chat_id }
      : {}),
    ...(isRecord(metadata.schedule) ? { schedule: metadata.schedule } : {}),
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

/**
 * A new chat in `project`, on its model unless `overrides` names another.
 * @param {Pick<ProjectEntry, "defaultChatPrompt" | "id" | "model" | "modelSpeed" | "provider" | "reasoningEffort">} project
 * @param {Partial<Pick<ChatEntry, "model" | "modelSpeed" | "permissionMode" | "provider" | "reasoningEffort" | "title">>} [overrides]
 * @returns {ChatEntry}
 */
export const createChatConfig = (project, overrides) => {
  const timestamp = new Date().toISOString();

  return {
    branchedFrom: null,
    ...(project.defaultChatPrompt !== undefined
      ? { chatPrompt: normalizeChatPrompt(project.defaultChatPrompt) }
      : {}),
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
