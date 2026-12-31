import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { keepEncryptionKey } from "./encryption-key.js";

const setup = (onTestFinished) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dream-key-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const userData = path.join(root, "user");
  mkdirSync(userData);
  const file = (folder) => path.join(root, folder, "Local State");
  const write = (folder, state) => {
    mkdirSync(path.join(root, folder), { recursive: true });
    writeFileSync(file(folder), JSON.stringify(state));
  };
  const read = (folder) => JSON.parse(readFileSync(file(folder), "utf8"));
  /** Starts a launch; answers how to report Chromium writing its file. */
  const launch = (folder, platform = "win32") => {
    let changed = () => {};
    keepEncryptionKey({
      platform,
      sessionData: path.join(root, folder),
      userData,
      watch: (_file, onChange) => {
        changed = onChange;
      },
    });
    return () => changed();
  };
  return { launch, read, write };
};
const state = (key) => ({ os_crypt: { encrypted_key: key } });

test("a launch starts with the key the first one made", ({
  onTestFinished,
}) => {
  const { launch, read, write } = setup(onTestFinished);
  const changed = launch("first");
  write("first", { ...state("one"), other: true });
  changed();
  launch("second");
  expect(read("second")).toEqual(state("one"));
});

test("a key Chromium had to replace is the one kept", ({ onTestFinished }) => {
  const { launch, read, write } = setup(onTestFinished);
  write("user", { ...state("old"), kept: 1 });
  const changed = launch("first");
  write("first", {});
  changed();
  expect(read("user")).toEqual({ ...state("old"), kept: 1 });
  write("first", state("new"));
  changed();
  expect(read("user")).toEqual({ ...state("new"), kept: 1 });
});

test("an OS that keeps the key itself is left alone", ({ onTestFinished }) => {
  const { launch, read, write } = setup(onTestFinished);
  write("user", state("old"));
  launch("first", "darwin");
  expect(() => read("first")).toThrow();
});
