// A JSON value, for the shapes whose fields carry arbitrary JSON. In a
// declaration file because a JSDoc type alias cannot refer to itself.
export type JsonValue =
  | null
  | string
  | number
  | boolean
  | JsonObject
  | JsonValue[];
export type JsonObject = { [key: string]: JsonValue | undefined };
