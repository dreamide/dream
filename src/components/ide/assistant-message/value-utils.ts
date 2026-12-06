export { isRecord } from "../../../../electron/shared/is-record.js";
export {
  getNumberFromPaths,
  getStringFromPaths,
} from "../../../../electron/shared/tool-call.js";

export const isString = (value: unknown): value is string =>
  typeof value === "string";
