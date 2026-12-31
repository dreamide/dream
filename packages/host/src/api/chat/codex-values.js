import { isRecord } from "@dream/protocol/is-record.js";

export { isRecord };

export const getString = (value) => (typeof value === "string" ? value : null);

export const getNonEmptyString = (value) =>
  typeof value === "string" && value.trim() ? value.trim() : null;

export const getFirstString = (...values) => {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }

  return null;
};

export const parseJsonObject = (value) => {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  try {
    const parsed = JSON.parse(value);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};
