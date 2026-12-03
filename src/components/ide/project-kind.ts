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
