/**
 * Skills a provider's CLI lists itself (commands/catalog.js), as Skill
 * catalog entries.
 *
 * Claude's list adds what scanning its skill folders cannot find: its
 * plugins' skills (`plugin:name`) and its own bundled ones, which have no
 * folder Dream can read. Grok's list is its whole Skill catalog.
 */

import path from "node:path";
import { dedupeSkillsByName, sortSkills } from "./scan.js";

/** @param {import("../commands/catalog.js").CatalogSkill} skill */
export const toProviderSkill = (skill, source) => ({
  ...(skill.argumentHint ? { argumentHint: skill.argumentHint } : {}),
  description: skill.description,
  directory: skill.path ? path.dirname(skill.path) : "",
  enabled: true,
  kind: "skill",
  name: skill.name,
  path: skill.path ?? "",
  ...(skill.pluginId ? { pluginId: skill.pluginId } : {}),
  scope: skill.scope,
  source,
});

/**
 * The skills found on disk, then those only the CLI knows. A name found on
 * disk keeps its entry: it has the path and the frontmatter.
 */
export const mergeListedSkills = (scanned, listed, source) =>
  sortSkills(
    dedupeSkillsByName([
      ...scanned,
      ...listed.map((skill) => toProviderSkill(skill, source)),
    ]),
  );
