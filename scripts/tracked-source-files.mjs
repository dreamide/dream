import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");

export function* trackedSourceFiles() {
  const names = execFileSync(
    "git",
    ["ls-files", "-z", "--", "src", "electron", "packages", "scripts"],
    { cwd: root, encoding: "utf8" },
  );
  for (const name of names.split("\0")) {
    if (!/\.(?:[cm]?[jt]sx?|css)$/.test(name)) continue;
    const file = path.join(root, name);
    // An unstaged deletion is still listed in the index.
    if (existsSync(file)) yield { name, text: readFileSync(file, "utf8") };
  }
}
