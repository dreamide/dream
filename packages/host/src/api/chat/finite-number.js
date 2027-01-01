/**
 * `value` when it is a finite number, otherwise undefined. Numeric strings
 * are not converted.
 * @param {unknown} value
 * @returns {number | undefined}
 */
export const toFiniteNumber = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
