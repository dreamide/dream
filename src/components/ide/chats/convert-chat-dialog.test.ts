import { expect, test } from "vitest";
import { folderNameForChat } from "./convert-chat-dialog";

test("a chat's title names its new folder", () => {
  expect(folderNameForChat("  Release notes: Q4 / 2026!  ")).toBe(
    "release-notes-q4-2026",
  );
  expect(folderNameForChat("日本語のメモ")).toBe("日本語のメモ");
  expect(folderNameForChat("???")).toBe("chat");
  expect(folderNameForChat(`${"a".repeat(47)} b`)).toBe("a".repeat(47));
});
