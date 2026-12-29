export const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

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
