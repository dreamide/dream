import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, expect, test } from "vitest";
import {
  forgetImage,
  readImageHistory,
  rememberImage,
} from "./image-history.js";

let folder;

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "dream-history-"));
});

test("an edit joins the stack of its image, known before or not", async () => {
  await Promise.all([
    rememberImage(folder, { file: "fox.png", prompt: "a fox" }),
    rememberImage(folder, { file: "fox-2.png", parent: "fox.png" }),
    rememberImage(folder, { file: "old-2.png", parent: "old.png" }),
  ]);

  const images = await readImageHistory(folder);
  expect(images.map(({ file, parent }) => [file, parent])).toEqual([
    ["fox.png", null],
    ["fox-2.png", "fox.png"],
    ["old.png", null],
    ["old-2.png", "old.png"],
  ]);
  const [fox, fox2, old, old2] = images.map(({ stack }) => stack);
  expect(fox2).toBe(fox);
  expect(old2).toBe(old);
  expect(old).not.toBe(fox);
  expect(await readdir(folder)).toEqual([".dream-history.json"]);
});

test("versions stay together without the one they came from", async () => {
  await rememberImage(folder, { file: "fox.png" });
  await rememberImage(folder, { file: "fox-2.png", parent: "fox.png" });
  await rememberImage(folder, { file: "fox-3.png", parent: "fox.png" });
  await forgetImage(folder, "fox.png");

  const [second, third] = await readImageHistory(folder);
  expect(second.stack).toBe(third.stack);
  expect([second.parent, third.parent]).toEqual([null, null]);

  // The name is used again by an image of its own.
  await rememberImage(folder, { file: "fox.png" });
  expect((await readImageHistory(folder)).at(-1).stack).not.toBe(second.stack);
});

test("starts over from a history nobody can read", async () => {
  await writeFile(path.join(folder, ".dream-history.json"), "{");
  expect(await readImageHistory(folder)).toEqual([]);
  await rememberImage(folder, { file: "fox.png" });
  expect(await readImageHistory(folder)).toHaveLength(1);
});
