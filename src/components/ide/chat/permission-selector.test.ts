// A Bot's chats show no more permission than its limit; the host caps
// what a turn runs with whatever the chat sends.
import { expect, test } from "vitest";
import { cappedPermissionMode } from "./permission-selector";

test("a mode beyond the limit is shown as the limit; within it, as it is", () => {
  expect(cappedPermissionMode("full-access", "auto-accept-edits")).toBe(
    "auto-accept-edits",
  );
  expect(cappedPermissionMode("ask", "auto-accept-edits")).toBe("ask");
  expect(cappedPermissionMode("full-access")).toBe("full-access");
});
