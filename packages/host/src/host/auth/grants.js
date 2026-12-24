// What a credential allows (GLOSSARY.md, Grant): a scope, a Project reach
// and a permission ceiling. Every principal has one. The launch token and
// a paired device reach every Project with no ceiling; an App token
// carries its own.
//
//   reach     { mode: "all" }                    every Project
//             { mode: "own" }                    Projects its token created,
//                                                worktrees of them included
//             { mode: "projects", projectIds }   those Projects
//   ceiling   the most a Chat run it starts may do, a permission mode; null
//             for none
//
// Outside its reach a Project does not exist to the caller: not listed, not
// found, no events. Reach limits what the API does for a token; the agent a
// run starts still runs as the Host's OS user, which the ceiling bounds.
// Pure: no Node built-ins.
import { CHAT_PERMISSION_MODES } from "@dream/protocol/chat-permissions.js";
import { hasScope } from "@dream/protocol/scopes.js";

/** The permission modes, from least to most. */
export const PERMISSION_MODES = CHAT_PERMISSION_MODES;

/** What a new App token gets unless told otherwise. */
export const DEFAULT_APP_GRANT = Object.freeze({
  ceiling: "auto-accept-edits",
  reach: Object.freeze({ mode: "own" }),
  scopes: Object.freeze(["view", "operate"]),
});

const EVERY_PROJECT = Object.freeze({ mode: "all" });

/** The most Projects a named reach may list. */
export const REACH_PROJECTS_MAX = 100;

const isId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9._:-]{1,200}$/.test(value);

/**
 * A reach from what a caller wrote: `all`, `own`, a list of Project ids, or
 * the stored shape. Null when it is none of those.
 * @param {unknown} value
 * @returns {{ mode: "all" } | { mode: "own" } | { mode: "projects", projectIds: string[] } | null}
 */
export const parseReach = (value) => {
  if (value === "all" || value?.mode === "all") return EVERY_PROJECT;
  if (value === "own" || value?.mode === "own") return { mode: "own" };
  const ids = Array.isArray(value)
    ? value
    : value?.mode === "projects"
      ? value.projectIds
      : typeof value === "string"
        ? value.split(",").map((id) => id.trim())
        : null;
  if (!Array.isArray(ids)) return null;
  const projectIds = [...new Set(ids)];
  return projectIds.length > 0 &&
    projectIds.length <= REACH_PROJECTS_MAX &&
    projectIds.every(isId)
    ? { mode: "projects", projectIds }
    : null;
};

/** A permission mode, or null when `value` names none. */
export const parseCeiling = (value) =>
  PERMISSION_MODES.includes(/** @type {any} */ (value)) ? value : null;

/**
 * The Grant `principal` acts under.
 * @param {{ kind: string, scopes: readonly string[], tokenId?: string, reach?: any, ceiling?: string | null } | null | undefined} principal
 */
export const grantOf = (principal) =>
  principal?.kind === "app"
    ? {
        ceiling: parseCeiling(principal.ceiling),
        reach: parseReach(principal.reach) ?? { mode: "own" },
        scopes: principal.scopes,
        tokenId: principal.tokenId ?? null,
      }
    : {
        ceiling: null,
        reach: EVERY_PROJECT,
        scopes: principal?.scopes ?? [],
        tokenId: null,
      };

/** Whether a Grant reaches every Project. */
export const reachesAll = (grant) => grant.reach.mode === "all";

/**
 * Whether `grant` reaches the Project `facts` describe (its id, and the App
 * token that created it). A Project nothing is known of is reached only by
 * a Grant that reaches every Project.
 * @param {{ reach: any, tokenId: string | null }} grant
 * @param {{ id?: string, owner?: string | null } | undefined} facts
 */
export const grantReaches = (grant, facts) => {
  if (grant.reach.mode === "all") return true;
  if (!facts?.id) return false;
  if (grant.reach.mode === "own")
    return Boolean(grant.tokenId) && facts.owner === grant.tokenId;
  return grant.reach.projectIds.includes(facts.id);
};

/**
 * The permission mode a run starts with under `ceiling`: the one asked for,
 * or the ceiling when that asks for more. An unknown mode counts as the
 * most. No ceiling leaves it as asked.
 * @param {string | undefined} requested
 * @param {string | null | undefined} ceiling
 */
export const capByCeiling = (requested, ceiling) => {
  const cap = parseCeiling(ceiling);
  if (!cap) return requested;
  const rank = (mode) => {
    const index = PERMISSION_MODES.indexOf(mode);
    return index < 0 ? PERMISSION_MODES.length : index;
  };
  return requested !== undefined && rank(requested) <= rank(cap)
    ? requested
    : cap;
};

/** The stricter of two ceilings; null when neither sets one. */
export const lowerCeiling = (a, b) => {
  const first = parseCeiling(a);
  const second = parseCeiling(b);
  if (!first) return second;
  if (!second) return first;
  return PERMISSION_MODES.indexOf(first) <= PERMISSION_MODES.indexOf(second)
    ? first
    : second;
};

/**
 * Whether `grant` may manage Host-wide settings and secrets. Host secrets
 * reach every Project's runs, so a partial-reach token cannot manage them.
 * @param {ReturnType<typeof grantOf>} grant
 */
export const canManageHost = (grant) =>
  hasScope(grant.scopes ?? [], "manage") && reachesAll(grant);

/**
 * Whether `grant` may create a Project with the given spec. Refuses calls
 * that would create a Project the Grant could not then reach.
 * @param {ReturnType<typeof grantOf> | null | undefined} grant
 * @param {{ hasPath?: boolean }} [spec]
 * @returns {{ ok: true } | { ok: false, message: string }}
 */
export const canCreateProject = (grant, { hasPath = false } = {}) => {
  if (!grant || reachesAll(grant)) return { ok: true };
  if (grant.reach.mode !== "own") {
    return {
      ok: false,
      message:
        "This token reaches only the Projects it names: it cannot make one.",
    };
  }
  if (hasPath) {
    return {
      ok: false,
      message:
        "A Project at a folder needs a token that reaches every Project; name a kind instead.",
    };
  }
  return { ok: true };
};

/**
 * Whether `grant` could ever call `operation` (scope and reach category).
 * What a specific call names is still checked against reach when invoked.
 * @param {{ scope: string, reach: string, makesProject?: boolean }} operation
 * @param {ReturnType<typeof grantOf>} grant
 */
export const canOfferOperation = (operation, grant) => {
  if (!hasScope(grant.scopes ?? [], operation.scope)) return false;
  if (reachesAll(grant)) return true;
  if (operation.reach === "every") return false;
  // Only a reach of its own Projects may make one.
  if (operation.reach === "create" || operation.makesProject)
    return grant.reach.mode === "own";
  return true;
};

/**
 * Whether `grant` may invoke a route requiring `scope` (`null` when not
 * served remotely) and `isHub` (whether it belongs to `/api/v1`).
 * @param {ReturnType<typeof grantOf>} grant
 * @param {{ scope: string | null, isHub: boolean }} route
 * @returns {{ ok: true } | { ok: false, reason: "not-served" | "scope" | "reach", scope?: string }}
 */
export const canUseRoute = (grant, { scope, isHub }) => {
  if (scope === null) return { ok: false, reason: "not-served" };
  if (!hasScope(grant.scopes ?? [], scope)) {
    return { ok: false, reason: "scope", scope };
  }
  if (!reachesAll(grant) && !isHub) {
    return { ok: false, reason: "reach" };
  }
  return { ok: true };
};

/**
 * Stamps `grant.ceiling` onto a run submission when the Grant carries one.
 * @template {Record<string, any>} T
 * @param {T} request
 * @param {ReturnType<typeof grantOf>} grant
 */
export const applyGrantCeiling = (request, grant) =>
  grant.ceiling ? { ...request, grantCeiling: grant.ceiling } : request;
