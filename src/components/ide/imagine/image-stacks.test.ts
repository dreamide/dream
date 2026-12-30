import { expect, test } from "vitest";
import { stackImages } from "./image-stacks";

const image = (file: string, parent: string | null, stack = "a") => ({
  file,
  parent,
  prompt: `made ${file}`,
  stack,
});

test("shows an image and its edits as one, where its newest file is", () => {
  const stacks = stackImages(
    ["fox-3.png", "owl.png", "fox-2.png", "fox.png"],
    [
      image("fox.png", null),
      image("fox-2.png", "fox.png"),
      image("fox-3.png", "fox.png"),
    ],
  );
  expect(stacks.map(({ latest }) => latest)).toEqual(["fox-3.png", "owl.png"]);
  expect(stacks[0].versions).toEqual([
    { file: "fox.png", madeFrom: null, prompt: "made fox.png" },
    { file: "fox-2.png", madeFrom: 1, prompt: "made fox-2.png" },
    { file: "fox-3.png", madeFrom: 1, prompt: "made fox-3.png" },
  ]);
});

test("a version that is gone leaves the others together", () => {
  const [stack, ...others] = stackImages(
    ["fox-3.png", "fox.png"],
    [
      image("fox.png", null),
      image("fox-2.png", "fox.png"),
      image("fox-3.png", "fox-2.png"),
    ],
  );
  expect(others).toEqual([]);
  expect(stack.versions.map(({ file, madeFrom }) => [file, madeFrom])).toEqual([
    ["fox.png", null],
    ["fox-3.png", null],
  ]);
});
