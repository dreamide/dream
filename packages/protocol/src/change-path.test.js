import { expect, test } from "vitest";
import {
  getProjectRelativeFilePath,
  normalizePathForCompare,
} from "./change-path.js";

test.each([
  ["C:\\Work\\APP\\File.ts", "c:/work/app/", "File.ts"],
  ["/app-copy/file", "/app", "/app-copy/file"],
  ["/app/readme", "/", "app/readme"],
  ["/app/readme", "", "/app/readme"],
  ["/app/readme", undefined, "/app/readme"],
  ["src\\index.ts", null, "src/index.ts"],
  ["", "/work", null],
])("display %s relative to %s", (file, root, expected) => {
  expect(getProjectRelativeFilePath(file, root)).toBe(expected);
});

test("preview keys ignore case, separators and trailing slashes", () => {
  expect(normalizePathForCompare("Src\\Example.ts/")).toBe("src/example.ts");
});
