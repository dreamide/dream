import {
  type ApiRequestOf,
  apiClient,
  getApiErrorMessage,
} from "@/lib/api-client";
import type { AiProvider } from "@/types/ide";
import { invalidateProviderCatalogs } from "../chat/provider-catalog";

export type SkillTarget =
  | "project-agents"
  | "project-claude"
  | "user-agents"
  | "user-claude";

export const SKILL_TARGETS: SkillTarget[] = [
  "project-agents",
  "project-claude",
  "user-agents",
  "user-claude",
];

export const SKILL_TOGGLE_PROVIDERS: AiProvider[] = ["anthropic", "openai"];

/** A failed skill request, with the server's reason or `fallback`. */
const skillRequest = async <T>(
  request: Promise<T>,
  fallback: string,
): Promise<T> => {
  try {
    return await request;
  } catch (error) {
    throw new Error(getApiErrorMessage(error, fallback));
  }
};

/** Each request goes to the Host: the Host whose skills are shown. */
export const createSkillRequest = async (
  input: ApiRequestOf<"createSkill">,
) => {
  const result = await skillRequest(
    apiClient.createSkill(input, {}),
    "Creating the skill failed.",
  );
  invalidateProviderCatalogs();
  return result;
};

export const setSkillEnabledRequest = async (
  input: ApiRequestOf<"setSkillEnabled">,
) => {
  await skillRequest(
    apiClient.setSkillEnabled(input, {}),
    "Updating the skill failed.",
  );
  invalidateProviderCatalogs(input.provider);
};

export type {
  ClaudeSkillLinkStatus,
  SkillFileContents,
} from "@dream/protocol/types/skills.js";

export const fetchClaudeSkillLinksRequest = () =>
  skillRequest(
    apiClient.claudeSkillLinks({}, {}),
    "Reading the Claude Code skill links failed.",
  );

export const setClaudeSkillLinksRequest = async (enabled: boolean) => {
  const status = await skillRequest(
    apiClient.setClaudeSkillLinks({ enabled }, {}),
    "Updating the Claude Code skill links failed.",
  );
  invalidateProviderCatalogs("anthropic");
  return status;
};

export const readSkillFileRequest = (input: ApiRequestOf<"readSkill">) =>
  skillRequest(apiClient.readSkill(input, {}), "Reading the skill failed.");

/**
 * Normalizes a skill name as the user types while keeping leading and trailing
 * hyphens intact so hyphenated names can be typed or edited in place.
 */
export const sanitizeSkillNameInput = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 64);

export const toSkillName = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");

export const isValidSkillName = (value: string) =>
  /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value) && value.length <= 64;
