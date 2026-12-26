// @ts-check
import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import {
  asNullableString,
  asRecord,
  asString,
  createEmptyPersistedState,
  isRecord,
  normalizeSavedPrompts,
  normalizeSettings,
  plainPersistedFieldsOf,
} from "./persisted-fields.js";
import {
  chatsByProjectOf,
  createDefaultChatConfig,
  ensureActiveProject,
  normalizeChat,
  normalizeProject,
  projectDirectoryKey,
  sanitizeProjectUiForChats,
} from "./persisted-projects.js";

/** @typedef {import("../../../src/types/ide").AppSettings} AppSettings */
/** @typedef {import("../../../src/types/ide").BrowserTabState} BrowserTabState */
/** @typedef {import("../../../src/types/ide").ChatConfig} ChatConfig */
/** @typedef {import("../../../src/types/ide").ChatPermissionMode} ChatPermissionMode */
/** @typedef {import("../../../src/types/ide").PersistedIdeState} PersistedIdeState */
/** @typedef {import("../../../src/types/ide").ProjectConfig} ProjectConfig */
/** @typedef {import("ai").UIMessage} UIMessage */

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
