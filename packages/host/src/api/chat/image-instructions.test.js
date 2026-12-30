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

test("an edit names the one image to change", () => {
  const edit = { file: "fox-2.png", prompt: "red" };
  expect(formatImageInstructions("openai", edit)).toContain(
    "edits one image: fox-2.png",
  );
  expect(formatImageInstructions("openai")).not.toContain("edits one image");
});
