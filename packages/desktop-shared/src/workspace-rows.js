// @ts-check
import {
  getProjectHostId,
  LOCAL_HOST_ID,
  projectFromRow,
  projectToCatalogRow,
} from "@dream/protocol/catalog-entries.js";
import {
  asNullableString,
  asRecord,
  asTimestamp,
  isRecord,
  PLAIN_PERSISTED_FIELD_NAMES,
  plainPersistedFieldsOf,
} from "./persisted-fields.js";
import { normalizeProjectUi } from "./persisted-projects.js";

/** @typedef {import("../../../src/types/ide").PersistedIdeState} PersistedIdeState */
/** @typedef {import("../../../src/types/ide").ProjectConfig} ProjectConfig */
/** @typedef {import("../../../src/types/ide").ProjectUiState} ProjectUiState */
/** @typedef {Record<string, unknown>} UnknownRecord */

// ── Rows ──────────────────────────────────────────────────────────────
//
// A client's workspace rows: which Projects it has open, in what order, and
// its view of each. A Project's catalog row is the Protocol's
// (catalog-entries.js); a workspace row caches it as a snapshot.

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
