import { readFileSync } from "node:fs";
import path from "node:path";
import { preprocessCSS, resolveConfig } from "vite";
import { describe, expect, it } from "vitest";

const RELAY_DIR = path.resolve(import.meta.dirname, "..");
const REPO_ROOT = path.resolve(RELAY_DIR, "../..");
const GLOBALS_CSS_PATH = path.join(REPO_ROOT, "src/app/globals.css");

describe("@dream/relay web build CSS", () => {
  it("generates Tailwind utilities from src/ when built from packages/relay cwd", async () => {
    const previousCwd = process.cwd();
    process.chdir(RELAY_DIR);
    try {
      const config = await resolveConfig(
        { configFile: path.join(RELAY_DIR, "vite.config.ts") },
        "build",
      );
      const source = readFileSync(GLOBALS_CSS_PATH, "utf8");
      const result = await preprocessCSS(source, GLOBALS_CSS_PATH, config);

      // Utilities used by the relay unlock screen and IDE shell layout.
      // Build the expected selectors dynamically so Tailwind's scanner does
      // not pick them up from this test file itself when base is packages/relay.
      const requiredSelectors = [
        `.${["h", "screen"].join("-")}`,
        `.${["min", "h", "screen"].join("-")}`,
        `.${["max", "w", "sm"].join("-")}`,
        `.${["bg", "surface", "900"].join("-")}`,
      ];
      for (const selector of requiredSelectors) {
        expect(result.code).toContain(selector);
      }
    } finally {
      process.chdir(previousCwd);
    }
  });
});
