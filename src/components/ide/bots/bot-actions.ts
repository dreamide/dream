import { BOT_KIND } from "@dream/desktop-shared/views.js";
import { useMemo } from "react";
import type { ProjectConfig } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import {
  canSaveNamedProjects,
  deleteNamedProject,
  namedProjectEditor,
} from "../named-projects";
import { isBotProject } from "../project-kind";
import { hostHasCapability } from "../store/host-capabilities";

export type BotSettings = Pick<
  ProjectConfig,
  | "model"
  | "provider"
  | "reasoningEffort"
  | "modelSpeed"
  | "name"
  | "icon"
  | "defaultChatPrompt"
>;

export const botsReady = () =>
  canSaveNamedProjects() && hostHasCapability("chat-prompts");

export const botEditor = (
  existing?: ProjectConfig,
): ((fields: BotSettings) => Promise<string>) =>
  namedProjectEditor(BOT_KIND, botsReady, existing);

/** Every bot, by name: each keeps its place whether its chats are open or not. */
export const useBots = () => {
  const projects = useIdeStore((s) => s.projects);
  const closed = useIdeStore((s) => s.closedProjects);
  return useMemo(
    () =>
      [...projects, ...closed]
        .filter(isBotProject)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [closed, projects],
  );
};

export const deleteBot = (id: string) => deleteNamedProject(id, botsReady);
