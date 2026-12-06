/**
 * Send-time handling of `$skill` mentions.
 *
 * The composer stores the literal `$name` in the message. Just before a turn
 * starts, the latest user message is checked against the provider's skill
 * catalog and the mention is turned into whatever that provider expands
 * natively. SKILL.md content is never pasted into the prompt: the agent
 * loads it itself, which keeps progressive disclosure, `allowed-tools` and
 * script-relative paths intact.
 *
 * How each provider takes the mention is data on its capabilities
 * (@dream/protocol/provider-capabilities.js):
 * - native: the CLI parses `$name` in user text itself (Codex).
 * - instruction: the message ends with an instruction to load the skill
 *   through the agent's own skill tool (Claude, OpenCode). Claude runs
 *   through an AI SDK provider that prefixes every user turn with `Human:`,
 *   so a leading `/name` would never reach its slash parser. Skills with
 *   `disable-model-invocation` cannot be loaded by Claude's Skill tool, so
 *   the model is pointed at the SKILL.md path to read instead, as it is for
 *   skills Claude cannot load at all (`readByPath`: a `.agents/skills`
 *   skill, listed for Claude by claude-skills.js).
 * - slash: the prompt is prefixed with `/name` (Antigravity, Grok), by
 *   the Turn prompt (turn-prompt.js) once the prompt is built.
 */

import path from "node:path";
import { getProviderCapabilities } from "@dream/protocol/provider-capabilities.js";
import { listProviderSkills } from "../skills/index.js";
import { getLatestUserMessage } from "./turn-prompt.js";

export const SKILL_MENTION_PATTERN =
  /(^|[\s([{])\$(?![0-9])([a-zA-Z0-9][a-zA-Z0-9:_-]*[a-zA-Z0-9]|[a-zA-Z])(?=$|[\s),.;:!?\]}])/g;

export const findSkillMentions = (text, skills) => {
  if (!text || !Array.isArray(skills) || skills.length === 0) {
    return [];
  }

  // Keep the first skill seen for each name so higher-precedence catalog
  // entries cannot be overwritten by later duplicates.
  const byName = new Map();
  for (const skill of skills) {
    const key = String(skill.name).toLowerCase();
    if (!byName.has(key)) {
      byName.set(key, skill);
    }
  }
  const pattern = new RegExp(SKILL_MENTION_PATTERN.source, "g");
  const mentions = [];
  let match = pattern.exec(text);
  while (match !== null) {
    const name = match[2];
    const skill = byName.get(name.toLowerCase());
    if (skill && skill.enabled !== false) {
      const start = match.index + match[1].length;
      mentions.push({ end: start + name.length + 1, name, skill, start });
    }
    match = pattern.exec(text);
  }
  return mentions;
};

export const getMessageText = (message) => {
  if (!message || !Array.isArray(message.parts)) {
    return "";
  }
  return message.parts
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
};

const uniqueSkills = (mentions) => {
  const seen = new Set();
  const skills = [];
  for (const mention of mentions) {
    const key = mention.skill.name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      skills.push(mention.skill);
    }
  }
  return skills;
};

const describeSkill = (skill) =>
  skill.description ? ` (${skill.description})` : "";

/**
 * The instruction appended for an "instruction" provider: load each skill
 * with the provider's skill tool, or (when the provider cannot load skills
 * the user alone may invoke) read the SKILL.md directly.
 */
export const buildSkillInstruction = (skills, style) => {
  const lines = ["Skills the user asked for in this message:"];
  for (const skill of skills) {
    if (skill.readByPath && skill.path) {
      lines.push(
        `- "${skill.name}"${describeSkill(skill)}: read its instructions at ${skill.path} with the Read tool and follow them for this request. Paths in it are relative to ${path.dirname(skill.path)}.`,
      );
    } else if (
      style.readUserInvocationOnly &&
      skill.userInvocationOnly &&
      skill.path
    ) {
      lines.push(
        `- "${skill.name}"${describeSkill(skill)}: this skill only runs on user request, so read its instructions at ${skill.path} with the Read tool and follow them for this request.`,
      );
    } else {
      lines.push(
        `- "${skill.name}"${describeSkill(skill)}: ${style.verb} it with ${style.toolLabel} before doing anything else, then follow its instructions for this request.`,
      );
    }
  }
  return lines.join("\n");
};

/**
 * Works out what to do with the mentions in `text` for `provider`.
 *
 * @returns {null | {
 *   skills: object[],
 *   instruction?: string,
 *   slashCommand?: string,
 * }}
 */
export const planSkillDispatch = ({ provider, skills, text }) => {
  const style = getProviderCapabilities(provider).skills;
  if (!style) {
    return null;
  }

  const mentions = findSkillMentions(text, skills);
  if (mentions.length === 0) {
    return null;
  }
  const invoked = uniqueSkills(mentions);

  switch (style.dispatch) {
    case "instruction":
      return {
        instruction: buildSkillInstruction(invoked, style),
        skills: invoked,
      };
    case "slash": {
      // One slash command per prompt; the last mention wins, matching what a
      // user typing `/name` in the agent's own composer would get.
      const last = mentions[mentions.length - 1];
      return { skills: invoked, slashCommand: last.skill.name };
    }
    default:
      return { skills: invoked };
  }
};

/**
 * Appends the dispatch instruction to the latest user message as an extra
 * text part, leaving the user's own text intact.
 */
export const applySkillDispatchToMessages = (messages, plan) => {
  if (!plan?.instruction || !Array.isArray(messages)) {
    return messages;
  }
  const latestUserMessage = getLatestUserMessage(messages);
  if (!latestUserMessage) {
    return messages;
  }
  return messages.map((message) =>
    message === latestUserMessage
      ? {
          ...message,
          parts: [
            ...(Array.isArray(message.parts) ? message.parts : []),
            { text: plan.instruction, type: "text" },
          ],
        }
      : message,
  );
};

/**
 * Looks up the provider's skills (cached) and plans the dispatch for the
 * latest user message. Never throws: a discovery failure just means the
 * mention is sent as plain text.
 */
export const resolveSkillDispatch = async ({
  mcpServers = [],
  messages,
  projectPath,
  provider,
}) => {
  if (!getProviderCapabilities(provider).skills) {
    return null;
  }

  const text = getMessageText(getLatestUserMessage(messages));
  if (!text || !new RegExp(SKILL_MENTION_PATTERN.source).test(text)) {
    return null;
  }

  try {
    const { skills } = await listProviderSkills({
      mcpServers,
      projectPath,
      provider,
    });
    return planSkillDispatch({ provider, skills, text });
  } catch (error) {
    console.warn(
      "[skills] Skill lookup failed; sending the mention as plain text.",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
};
