import { trackedSourceFiles } from "./tracked-source-files.mjs";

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

const failures = [];
for (const { name, text } of trackedSourceFiles()) {
  text.split("\n").forEach((line, index) => {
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
