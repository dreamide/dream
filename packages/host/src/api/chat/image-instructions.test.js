import { expect, test } from "vitest";
import { formatImageInstructions } from "./image-instructions.js";

test("only an agent that reports no images is told to save them", () => {
  expect(formatImageInstructions("antigravity")).toContain(
    "then save it in the current folder",
  );
  for (const provider of ["openai", "grok"]) {
    expect(formatImageInstructions(provider)).toContain("Do not copy");
  }
});
