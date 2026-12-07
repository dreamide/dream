import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Lint suppressions may only shrink. scripts/suppression-baseline.json holds
// how many each file has; a file that gains one fails, and a file that loses
// one must lower its number (`node scripts/check-suppressions.mjs --write`,
// which refuses to raise anything).
const SELF = "scripts/check-suppressions.mjs";
const BASELINE = "scripts/suppression-baseline.json";
const DIRECTIVE = new RegExp(`${"biome"}-ignore(?:-all|-start)? lint/`, "g");
const HINT =
  "Fix the code the lint is pointing at. For a read that must run again when something changes, use useRefreshingRead from src/hooks/use-refreshing-read.ts instead of an effect with a suppressed dependency list.";

const root = fileURLToPath(new URL("../", import.meta.url));
const baseline = JSON.parse(readFileSync(new URL(BASELINE, `file://${root}`)));

const counts = {};
const tracked = execFileSync(
  "git",
  ["ls-files", "-z", "--", "src", "electron", "scripts"],
  { cwd: root, encoding: "utf8" },
)
  .split("\0")
  .filter(
    (name) => name && name !== SELF && /\.(?:[cm]?[jt]sx?|mts|css)$/.test(name),
  );
for (const name of tracked) {
  const found = readFileSync(new URL(name, `file://${root}`), "utf8").match(
    DIRECTIVE,
  );
  if (found) counts[name] = found.length;
}

const grew = [];
const shrank = [];
for (const name of new Set([
  ...Object.keys(counts),
  ...Object.keys(baseline),
])) {
  const now = counts[name] ?? 0;
  const allowed = baseline[name] ?? 0;
  if (now > allowed)
    grew.push(`${name}: ${now} suppressions, baseline ${allowed}`);
  if (now < allowed) shrank.push(name);
}

if (grew.length) {
  console.error(`Lint suppressions grew:\n${grew.join("\n")}\n${HINT}`);
  process.exitCode = 1;
} else if (process.argv.includes("--write")) {
  const sorted = Object.fromEntries(
    Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)),
  );
  writeFileSync(
    new URL(BASELINE, `file://${root}`),
    `${JSON.stringify(sorted, null, 2)}\n`,
  );
  console.log(`Wrote ${BASELINE}.`);
} else if (shrank.length) {
  console.error(
    `Suppressions were removed, so lower their baseline:\n${shrank.join("\n")}\nRun: node scripts/check-suppressions.mjs --write`,
  );
  process.exitCode = 1;
} else {
  console.log("Suppression check passed.");
}
