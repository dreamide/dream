export {
  getNumberFromPaths,
  getStringFromPaths,
  isRecord,
} from "@dream/protocol/tool-call.js";

export const isString = (value: unknown): value is string =>
  typeof value === "string";
