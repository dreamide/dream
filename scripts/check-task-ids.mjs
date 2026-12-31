import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Task documents are deleted once their work ships, so a task ID in code
// points at nothing. Standard names that share the shape are allowed.
const TASK_ID = /\b[A-Z][A-Z0-9]{1,5}-\d{2,3}\b/g;
const STANDARD_NAMES = new Set([
  "SHA-224",
  "SHA-256",
  "SHA-384",
  "SHA-512",
  "UTF-16",
  "UTF-32",
]);

const root = fileURLToPath(new URL("../", import.meta.url));
const files = execFileSync(
  "git",
  ["ls-files", "-z", "--", "src", "electron", "scripts"],
  { cwd: root, encoding: "utf8" },
)
  .split("\0")
  .filter((name) => /\.(?:[cm]?[jt]sx?|mts)$/.test(name));

const failures = [];
for (const name of files) {
  const lines = readFileSync(new URL(name, `file://${root}`), "utf8").split(
    "\n",
  );
  lines.forEach((line, index) => {
    for (const [id] of line.matchAll(TASK_ID)) {
      if (!STANDARD_NAMES.has(id)) {
        failures.push(`${name}:${index + 1}: ${id}`);
      }
    }
  });
}

if (failures.length) {
  console.error(
    `Task IDs in code point at task documents that are deleted once the work ships:\n${failures.join("\n")}\n` +
      "Say what the code does on its own terms. Record unbuilt work in docs/architecture/backlog.md.\n" +
      "If the match is a standard name, add it to STANDARD_NAMES in scripts/check-task-ids.mjs.",
  );
  process.exitCode = 1;
} else {
  console.log("Task-ID check passed.");
}
