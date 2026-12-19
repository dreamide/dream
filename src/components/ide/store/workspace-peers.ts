import {
  decodePersistedState,
  normalizeProjectUi,
} from "@dream/desktop-shared/persisted-state-codec.js";
import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import { HOST_SETTING_KEYS } from "@dream/protocol/host-settings.js";
import type { PersistedWorkspace, ProjectConfig } from "@/types/ide";
import type { IdeState } from "./ide-store-types";
import { applyWorkspaceRemoval } from "./project-runtime-state";
import { settleSettings } from "./settings-actions";
import { settle } from "./workspace-document";

const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

// Host-owned settings have their own event stream and authority; SSH hosts
// are desktop-only. Shared by peer merging and baseline rebasing so the two
// never drift.
const PEER_EXCLUDED_SETTING_KEYS = new Set<string>([
  ...HOST_SETTING_KEYS,
  "mcpServers",
  "sshHosts",
]);

export const isPeerSharedSettingKey = (key: string) =>
  !PEER_EXCLUDED_SETTING_KEYS.has(key);

export const isPeerSharedConfigKey = (key: string) =>
  key === "chatSort" ||
  (key.startsWith("settings.") &&
    isPeerSharedSettingKey(key.slice("settings.".length)));

// Catalog membership belongs to each host. Tabs share workspace placement
// for projects already in that catalog. Selection, drafts, scroll, the
// browser and terminal sessions stay local to the tab.
export function mergePeerWorkspace(
  state: IdeState,
  peer: PersistedWorkspace,
  keepOpen: (id: string) => boolean,
  only?: ReadonlySet<string>,
): Partial<IdeState> | null {
  const incoming = decodePersistedState(peer);
  const patch: Partial<IdeState> = {};
  if (peer.chatSort !== undefined && state.chatSort !== incoming.chatSort)
    patch.chatSort = incoming.chatSort;
  if (
    Array.isArray(peer.savedPrompts) &&
    !equal(state.savedPrompts, incoming.savedPrompts)
  )
    patch.savedPrompts = incoming.savedPrompts;
  const settings = {
    ...state.settings,
    ...Object.fromEntries(
      Object.entries(incoming.settings).filter(
        ([key]) =>
          isPeerSharedSettingKey(key) &&
          Object.hasOwn(peer.settings ?? {}, key),
      ),
    ),
  };
  const rows = new Map(
    peer.workspaceProjects.map((row) => [row.projectId, row]),
  );
  const open = new Set(state.projects.map((p) => p.id));
  const closedProjectIds: string[] = [];
  const projects: ProjectConfig[] = [];
  const closedProjects: ProjectConfig[] = [];
  for (const project of [...state.projects, ...state.closedProjects]) {
    const row = rows.get(project.id);
    const wasOpen = open.has(project.id);
    if (
      !row ||
      (only && !only.has(project.id)) ||
      row.hostId !== getProjectHostId(project) ||
      project.standalone
    ) {
      (wasOpen ? projects : closedProjects).push(project);
      continue;
    }
    const shared = normalizeProjectUi(row.ui);
    const ui = {
      ...project.ui,
      chatHistoryPanelOpen: shared.chatHistoryPanelOpen,
      changesDiffWordWrap: shared.changesDiffWordWrap,
      fileEditorWordWrap: shared.fileEditorWordWrap,
      panelSizes: shared.panelSizes,
      rightPanelOpen: shared.rightPanelOpen,
      rightPanelView: shared.rightPanelView,
      multiChat: shared.multiChat,
      ...(shared.multiChat
        ? {
            openChatIds: shared.openChatIds,
            chatColumnWidths: shared.chatColumnWidths,
          }
        : {}),
    };
    const show = row.status === "open" || (wasOpen && keepOpen(project.id));
    if (wasOpen && !show) closedProjectIds.push(project.id);
    (show ? projects : closedProjects).push(
      equal(project.ui, ui) ? project : { ...project, ui },
    );
  }
  const order = (p: ProjectConfig) =>
    rows.get(p.id)?.sortOrder ?? Number.MAX_SAFE_INTEGER;
  const changed = (list: ProjectConfig[], previous: ProjectConfig[]) => {
    list.sort((a, b) => order(a) - order(b));
    return (
      list.length !== previous.length || list.some((p, i) => p !== previous[i])
    );
  };
  const reordered = changed(projects, state.projects);
  const moved = changed(closedProjects, state.closedProjects);
  if (reordered || moved) {
    const doc = settle({ ...state, projects, closedProjects }, settings);
    Object.assign(
      patch,
      applyWorkspaceRemoval(state, {
        doc,
        closedProjectIds,
        removedChatIds: [],
        removedProjectIds: [],
      }),
    );
  }
  if (!equal(state.settings, settings))
    Object.assign(patch, settleSettings({ ...state, ...patch }, settings));
  return Object.keys(patch).length ? patch : null;
}
