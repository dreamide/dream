/**
 * What Grok Build lists for a project, as its ACP agent advertises it
 * (`available_commands_update`) while a session starts. Read on a session
 * that is never prompted and closed at once. The list holds its commands and
 * its skills together; a skill is the entry whose `_meta.path` is a SKILL.md.
 */

import os from "node:os";
import path from "node:path";
import {
  authenticateGrokAcp,
  initializeGrokAcp,
  spawnGrokAcp,
} from "../providers/grok-acp.js";
import { isHiddenSkillPath } from "../skills/scan.js";

const READ_TIMEOUT_MS = 30_000;

const asString = (value) => (typeof value === "string" ? value : "");

const hasName = (entry) => typeof entry?.name === "string" && entry.name;

/** The SKILL.md behind an advertised entry, or "" for a command. */
const skillPathOf = (entry) => {
  const file = asString(entry?._meta?.path);
  // ACP paths can use either slash style.
  return path.win32.basename(file).toLowerCase() === "skill.md" ? file : "";
};

/** @returns {import("./index.js").AgentCommand | null} */
export const toGrokAgentCommand = (command) =>
  hasName(command)
    ? {
        aliases: [],
        argumentHint: asString(command.input?.hint),
        description: asString(command.description),
        name: command.name,
        source: "custom",
      }
    : null;

const GROK_SCOPES = { bundled: "system", project: "project", user: "user" };

/** @returns {import("./catalog.js").CatalogSkill} */
export const toGrokCatalogSkill = (entry) => {
  const skillPath = skillPathOf(entry);
  const qualified = asString(entry._meta?.qualifiedName) || entry.name;
  const separator = qualified.indexOf(":");
  const prefix = separator > 0 ? qualified.slice(0, separator) : "";
  // `user:tdd` is a scope; `mattpocock-skills:tdd` is a plugin.
  const pluginId = prefix && !(prefix in GROK_SCOPES) ? prefix : undefined;
  return {
    argumentHint: asString(entry.input?.hint),
    description: asString(entry.description),
    name: entry.name,
    path: skillPath,
    ...(pluginId ? { pluginId } : {}),
    scope: pluginId
      ? "plugin"
      : (GROK_SCOPES[asString(entry._meta?.scope)] ?? "user"),
  };
};

/**
 * Splits Grok's advertised list into its commands and its skills. Skills
 * inside hidden folders (such as `.trash` or `.staging`) are in neither.
 */
export const splitGrokCommands = (advertised) => {
  const entries = (Array.isArray(advertised) ? advertised : []).filter(hasName);
  return {
    commands: entries
      .filter((entry) => !skillPathOf(entry))
      .map(toGrokAgentCommand),
    skills: entries
      .filter((entry) => {
        const skillPath = skillPathOf(entry);
        return skillPath && !isHiddenSkillPath(skillPath);
      })
      .map(toGrokCatalogSkill),
  };
};

/** @returns {Promise<import("./catalog.js").AgentCatalog>} */
export const readGrokCatalog = async ({ projectPath }) => {
  // A session needs a folder, and Grok rejects one without it ("Invalid
  // params"). With no project (the Skills settings), the home folder gives
  // the user's own and bundled skills.
  const cwd = projectPath || os.homedir();
  const connection = await spawnGrokAcp({ cwd });
  let advertised = null;
  connection.onNotification = (method, params) => {
    const update = params?.update;
    if (
      method === "session/update" &&
      update?.sessionUpdate === "available_commands_update" &&
      Array.isArray(update.availableCommands)
    ) {
      advertised = update.availableCommands;
    }
  };
  connection.onRequest = () => ({ outcome: { outcome: "cancelled" } });
  try {
    const initializeResult = await initializeGrokAcp(connection);
    await authenticateGrokAcp(connection, initializeResult);
    await connection.request(
      "session/new",
      { cwd, mcpServers: [] },
      READ_TIMEOUT_MS,
    );
    return splitGrokCommands(advertised);
  } finally {
    connection.close();
  }
};
