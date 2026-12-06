/** @typedef {"ask" | "auto-accept-edits" | "full-access"} ChatPermissionMode */

/** Every permission mode, from the one that allows least to the most. */
export const CHAT_PERMISSION_MODES = Object.freeze(
  /** @type {const} */ (["ask", "auto-accept-edits", "full-access"]),
);

/**
 * Normalize persisted permissions without turning an unknown value into a grant.
 * The former Standard setting depended on the former Plan/Build setting.
 * @param {unknown} value
 * @param {unknown} [legacyAgentMode]
 * @param {ChatPermissionMode} [fallback]
 * @returns {ChatPermissionMode}
 */
export const normalizeChatPermissionMode = (
  value,
  legacyAgentMode,
  fallback = "full-access",
) => {
  if (
    value === "ask" ||
    value === "auto-accept-edits" ||
    value === "full-access"
  ) {
    return value;
  }
  if (value === "standard") {
    return legacyAgentMode === "plan" ? "ask" : "auto-accept-edits";
  }
  return value == null ? fallback : "ask";
};
