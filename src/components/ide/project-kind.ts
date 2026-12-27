import type {
  ProjectConfig,
  ProjectStandaloneInfo,
  RightPanelView,
} from "@/types/ide";

type WithStandalone = Pick<ProjectConfig, "standalone">;
type OfKind<T, K extends ProjectStandaloneInfo["kind"]> = T & {
  standalone: Extract<ProjectStandaloneInfo, { kind: K }>;
};

/** A standalone chat's Project (GLOSSARY.md, Standalone chat). */
export const isStandaloneChatProject = <T extends WithStandalone>(
  project: T | null | undefined,
): project is OfKind<T, "chat"> => project?.standalone?.kind === "chat";

/** A Project the user opened as a folder: a tab of its own in the Code view. */
export const isOrdinaryProject = (
  project: WithStandalone | null | undefined,
): boolean => !project?.standalone;

/**
 * What a Project's right panel shows when `view` is asked for, or was saved.
 * A standalone chat has no Git; whatever a Project cannot show becomes its
 * files.
 */
export const rightPanelViewFor = (
  project: WithStandalone,
  view: RightPanelView,
): RightPanelView =>
  view === "git" && !isOrdinaryProject(project) ? "explorer" : view;

/**
 * The open standalone project of `kind` its view shows: the active
 * Project when it is one, else the one used last. Busy standalone projects
 * stay open unshown, so more than one of a kind can be open.
 */
export const shownStandaloneProject = <
  T extends WithStandalone & Pick<ProjectConfig, "id" | "lastUsedAt">,
  K extends ProjectStandaloneInfo["kind"],
>(
  projects: readonly T[],
  activeProjectId: string | null,
  kind: K,
): OfKind<T, K> | null => {
  let shown: OfKind<T, K> | null = null;
  let shownAt = Number.NEGATIVE_INFINITY;
  for (const project of projects) {
    if (project.standalone?.kind !== kind) continue;

    const ofKind = project as OfKind<T, K>;
    if (project.id === activeProjectId) return ofKind;
    // Saved times may carry offsets: compare instants. On a tie, or with no
    // time, the later one in the list wins.
    const usedAt = Date.parse(project.lastUsedAt ?? "");
    const at = Number.isFinite(usedAt) ? usedAt : Number.NEGATIVE_INFINITY;
    if (!shown || at >= shownAt) {
      shown = ofKind;
      shownAt = at;
    }
  }
  return shown;
};

/** The open standalone chat project the Chats view shows. */
export const shownStandaloneChatProject = <
  T extends WithStandalone & Pick<ProjectConfig, "id" | "lastUsedAt">,
>(
  projects: readonly T[],
  activeProjectId: string | null,
) => shownStandaloneProject(projects, activeProjectId, "chat");

/** The views the header switches between, one per kind of Project. */
export type ShellView = "chats" | "code";

/**
 * The view a Project renders in: a standalone chat's in the Chats view,
 * every other Project's in the Code view. With no active Project the
 * new-project page is on screen, which belongs to the Code view.
 */
export const shellViewOf = (
  project: WithStandalone | null | undefined,
): ShellView => (isStandaloneChatProject(project) ? "chats" : "code");

/**
 * The open ordinary Project used last, which the Code view returns to;
 * null when none is open. On a tie, or with no time, the later one in the
 * list wins, as for the shown standalone project.
 */
export const lastUsedOrdinaryProject = <
  T extends WithStandalone & Pick<ProjectConfig, "id" | "lastUsedAt">,
>(
  projects: readonly T[],
): T | null => {
  let last: T | null = null;
  let lastAt = Number.NEGATIVE_INFINITY;
  for (const project of projects) {
    if (!isOrdinaryProject(project)) continue;

    const usedAt = Date.parse(project.lastUsedAt ?? "");
    const at = Number.isFinite(usedAt) ? usedAt : Number.NEGATIVE_INFINITY;
    if (!last || at >= lastAt) {
      last = project;
      lastAt = at;
    }
  }
  return last;
};
