// @ts-check

/**
 * A non-null, non-array object whose keys can be read.
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
export const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
