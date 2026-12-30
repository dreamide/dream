import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { createImageCollector } from "./image-collector.js";
import { readImageHistory } from "./image-history.js";

let folder;
let session;

beforeEach(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "dream-images-"));
  folder = path.join(root, "collection");
  session = path.join(root, "session");
  await Promise.all([mkdir(folder), mkdir(session)]);
});

test("names a copy after its prompt and never overwrites", async () => {
  await writeFile(path.join(folder, "a-red-fox.png"), "mine");
  const source = path.join(session, "exec-1.PNG");
  await writeFile(source, "made");
  const images = await createImageCollector(folder);

  const files = await Promise.all([
    images.save(source, "A red fox!"),
    images.save(source, "A red fox!"),
  ]);

  expect(files.sort()).toEqual(["a-red-fox-2.png", "a-red-fox-3.png"]);
  expect(await readFile(path.join(folder, "a-red-fox.png"), "utf8")).toBe(
    "mine",
  );
  expect(await readFile(source, "utf8")).toBe("made");
});

test("names a copy in any script, and one nobody described", async () => {
  const source = path.join(session, "1.jpg");
  await writeFile(source, "made");
  const images = await createImageCollector(folder);
  expect(await images.save(source, "赤い ガラス")).toBe("赤い-ガラス.jpg");
  expect(await images.save(source, "Café ../at\\night")).toBe(
    "café-at-night.jpg",
  );
  expect(await images.save(source, null)).toBe("image.jpg");
});

test("names a copy after the user's words before the agent's", async () => {
  const source = path.join(session, "1.png");
  await writeFile(source, "made");
  const prompt = "Create one square image: a fox";
  const asked = await createImageCollector(folder, { asked: "A shy fox" });
  expect(await asked.save(source, prompt)).toBe("a-shy-fox.png");
  const silent = await createImageCollector(folder, { asked: " " });
  expect(await silent.save(source, prompt)).toBe(
    "create-one-square-image-a-fox.png",
  );
});

test("leaves an image the agent put in the folder where it is", async () => {
  const images = await createImageCollector(folder);
  await writeFile(path.join(folder, "fox.png"), "made");
  expect(await images.save(path.join(folder, "fox.png"), "x")).toBe("fox.png");
  expect(await readdir(folder)).toEqual([".dream-history.json", "fox.png"]);
  expect(await images.findNew()).toEqual([]);
});

test("refuses a file that is not an image", async () => {
  await writeFile(path.join(session, "auth.json"), "secret");
  const images = await createImageCollector(folder);
  await expect(
    images.save(path.join(session, "auth.json"), "x"),
  ).rejects.toThrow("no image");
  expect(await readdir(folder)).toEqual([]);
});

test("finds images that appeared or changed, and nothing else", async () => {
  await writeFile(path.join(folder, "old.png"), "old");
  await writeFile(path.join(folder, "edited.png"), "before");
  const source = path.join(session, "1.png");
  await writeFile(source, "made");
  const images = await createImageCollector(folder);

  await images.save(source, "saved");
  await writeFile(path.join(folder, "edited.png"), "after, longer");
  await writeFile(path.join(folder, "new.webp"), "new");
  await writeFile(path.join(folder, "notes.txt"), "text");

  expect(await images.findNew()).toEqual(["edited.png", "new.webp"]);
});

test("a folder that is gone fails the turn's setup, not later", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await expect(
    createImageCollector(path.join(folder, "missing")),
  ).rejects.toThrow();
});

test("an image one chat's turn made is not new to another's", async () => {
  const source = path.join(session, "1.png");
  await writeFile(source, "made");
  const first = await createImageCollector(folder);
  const second = await createImageCollector(folder);

  await first.save(source, "a fox");
  await writeFile(path.join(folder, "owl.png"), "new");

  expect(await second.findNew()).toEqual(["owl.png"]);
  expect(await first.findNew()).toEqual([]);
});

test("an edit is named after its image and remembered as made from it", async () => {
  await writeFile(path.join(folder, "fox-2.png"), "original");
  const source = path.join(session, "1.png");
  await writeFile(source, "made");
  const images = await createImageCollector(folder, {
    asked: "@fox-2.png make it red",
    edit: { file: "fox-2.png", prompt: "make it red" },
  });

  expect(await images.save(source, "red fox")).toBe("fox.png");
  // An agent that saves its own, and one changed where it was.
  await writeFile(path.join(folder, "mine.png"), "made");
  await writeFile(path.join(folder, "fox-2.png"), "changed in place");
  expect(await images.findNew()).toEqual(["fox-2.png", "mine.png"]);

  const history = await readImageHistory(folder);
  expect(
    history.map(({ file, parent, prompt }) => [file, parent, prompt]),
  ).toEqual([
    ["fox-2.png", null, null],
    ["fox.png", "fox-2.png", "make it red"],
    ["mine.png", "fox-2.png", "make it red"],
  ]);
  expect(new Set(history.map(({ stack }) => stack)).size).toBe(1);
});
