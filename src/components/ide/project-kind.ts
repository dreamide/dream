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
 * The open standalone project of `kind` its tab stands for: the active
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

/** The open standalone chat project the Chats tab stands for. */
export const shownStandaloneChatProject = <
  T extends WithStandalone & Pick<ProjectConfig, "id" | "lastUsedAt">,
>(
  projects: readonly T[],
  activeProjectId: string | null,
) => shownStandaloneProject(projects, activeProjectId, "chat");

/** The open Bot's Project the Bots tab stands for. */
export const shownBotProject = <
  T extends WithStandalone & Pick<ProjectConfig, "id" | "lastUsedAt">,
>(
  projects: readonly T[],
  activeProjectId: string | null,
) => shownStandaloneProject(projects, activeProjectId, "bot");
