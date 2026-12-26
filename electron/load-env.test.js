import path from "node:path";
import { expect, test, vi } from "vitest";
import { applyDevelopmentDatabasePath } from "./load-env.js";

vi.mock("dotenv", () => ({
  config: () => ({ parsed: { DREAM_DB_PATH: "dev.db" } }),
}));

const dataDirectory = path.resolve("Application Support", "dreamide");

test("development uses the checkout database when an older host exports the installed default", () => {
  const env = { DREAM_DB_PATH: path.join(dataDirectory, "dream.db") };
  applyDevelopmentDatabasePath(dataDirectory, env);
  expect(env.DREAM_DB_PATH).toBe("dev.db");
});

test("development preserves a custom database supplied by the caller", () => {
  const env = { DREAM_DB_PATH: path.resolve("other", "dream.db") };
  applyDevelopmentDatabasePath(dataDirectory, env);
  expect(env.DREAM_DB_PATH).toBe(path.resolve("other", "dream.db"));
});
