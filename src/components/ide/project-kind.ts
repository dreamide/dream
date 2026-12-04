// Which kind of Project a Project is, for the places that treat them apart:
// a standalone chat's Project lives in the Chats tab, a Bot's in the Bots
// tab, and every other Project is a tab of its own.
import type { ProjectConfig, ProjectStandaloneInfo } from "@/types/ide";

type WithStandalone = Pick<ProjectConfig, "standalone">;

type OfKind<T, K extends ProjectStandaloneInfo["kind"]> = T & {
  standalone: Extract<ProjectStandaloneInfo, { kind: K }>;
};

/** A standalone chat's Project (GLOSSARY.md, Standalone chat). */
export const isStandaloneChatProject = <T extends WithStandalone>(
  project: T | null | undefined,
): project is OfKind<T, "chat"> => project?.standalone?.kind === "chat";

/** A Bot's Project, whose folder is its bot home (GLOSSARY.md, Bot). */
export const isBotProject = <T extends WithStandalone>(
  project: T | null | undefined,
): project is OfKind<T, "bot"> => project?.standalone?.kind === "bot";

/** A Project the user opened as a folder: a tab of its own. */
export const isOrdinaryProject = (
  project: WithStandalone | null | undefined,
): boolean => !project?.standalone;

/**
 * The open standalone chat project the Chats tab stands for: the active
 * Project when it is one, else the one used last. Busy standalone chats stay
 * open unshown, so more than one can be open.
 */
export const shownStandaloneChatProject = <
  T extends WithStandalone & Pick<ProjectConfig, "id" | "lastUsedAt">,
>(
  projects: readonly T[],
  activeProjectId: string | null,
): OfKind<T, "chat"> | null => {
  let shown: OfKind<T, "chat"> | null = null;
  let shownAt = Number.NEGATIVE_INFINITY;
  for (const project of projects) {
    if (!isStandaloneChatProject(project)) continue;
    if (project.id === activeProjectId) return project;
    // Saved times may carry offsets: compare instants. On a tie, or with no
    // time, the later one in the list wins.
    const usedAt = Date.parse(project.lastUsedAt ?? "");
    const at = Number.isFinite(usedAt) ? usedAt : Number.NEGATIVE_INFINITY;
    if (!shown || at >= shownAt) {
      shown = project;
      shownAt = at;
    }
  }
  return shown;
};
