import { BOT_KIND } from "@dream/desktop-shared/views.js";
import type { ProjectConfig } from "@/types/ide";
import {
  canSaveNamedProjects,
  deleteNamedProject,
  namedProjectEditor,
  openNamedProjects,
} from "../named-projects";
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

export const openBotsView = () => openNamedProjects(BOT_KIND);

export const botsReady = () =>
  canSaveNamedProjects() && hostHasCapability("chat-prompts");

export const botEditor = (
  existing?: ProjectConfig,
): ((fields: BotSettings) => Promise<void>) =>
  namedProjectEditor(BOT_KIND, botsReady, existing);

export const deleteBot = (id: string) => deleteNamedProject(id, botsReady);
