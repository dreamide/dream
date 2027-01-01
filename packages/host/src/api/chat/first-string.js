/**
 * The first value that is a non-blank string, or null.
 * @param {...unknown} values
 * @returns {string | null}
 */
export const getFirstString = (...values) => {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }

  return null;
};
