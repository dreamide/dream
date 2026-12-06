// How much a Bot's turns may do (GLOSSARY.md, Bot): its permission limit,
// and the cap every one of its turns runs under. A module of its own so
// the stores can use it without loading the Bot service.

import { CHAT_PERMISSION_MODES } from "@dream/protocol/chat-permissions.js";

/** Who may run a Bot's turns, from least to most. */
export const BOT_PERMISSION_LIMITS = CHAT_PERMISSION_MODES;

export const DEFAULT_BOT_PERMISSION_LIMIT = "auto-accept-edits";

/**
 * The permission mode a Bot's turn runs with: the one asked for, or its
 * limit when that asks for more. An unknown mode is treated as the most.
 * @param {string | undefined} requested
 * @param {string | null | undefined} limit
 */
export const capBotPermission = (requested, limit) => {
  const rank = (mode) => {
    const index = BOT_PERMISSION_LIMITS.indexOf(mode);
    return index < 0 ? BOT_PERMISSION_LIMITS.length : index;
  };
  const cap = BOT_PERMISSION_LIMITS.includes(limit)
    ? limit
    : DEFAULT_BOT_PERMISSION_LIMIT;
  return rank(requested) <= rank(cap) && requested !== undefined
    ? requested
    : cap;
};
