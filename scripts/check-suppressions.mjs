import { readFileSync, writeFileSync } from "node:fs";
import { trackedSourceFiles } from "./tracked-source-files.mjs";

// Lint suppressions may only shrink. scripts/suppression-baseline.json holds
// how many each file has; a file that gains one fails, and a file that loses
// one must lower its number (`node scripts/check-suppressions.mjs --write`,
// which refuses to raise anything).
const BASELINE = new URL("./suppression-baseline.json", import.meta.url);
const DIRECTIVE =
  /\bbiome-ignore(?:-all|-start)?[ \t]+(?:[^:\r\n]*?[ \t]+)?lint(?=[/:\s])/g;
const HINT =
  "Fix the code the lint is pointing at. For a read that must run again when something changes, restructure the effect so every value it reads is listed.";

const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
const counts = {};
for (const { name, text } of trackedSourceFiles()) {
  const found = text.match(DIRECTIVE);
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
    Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  writeFileSync(BASELINE, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`Wrote scripts/suppression-baseline.json.`);
} else if (shrank.length) {
  console.error(
    `Suppressions were removed, so lower their baseline:\n${shrank.join("\n")}\nRun: node scripts/check-suppressions.mjs --write`,
  );
  process.exitCode = 1;
} else {
  console.log("Suppression check passed.");
}
