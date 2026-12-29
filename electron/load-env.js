import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { desktopDatabasePath } from "./app-paths.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appRoot = path.resolve(__dirname, "..");

const { parsed } = loadDotenv({
  path: path.join(appRoot, ".env"),
  quiet: true,
});

// Terminals opened by older hosts inherit the installed app's default
// database. In development only, let the checkout's .env replace that
// default while preserving custom paths supplied by the caller.
export function applyDevelopmentDatabasePath(dataDirectory, env = process.env) {
  const devDatabase = parsed?.DREAM_DB_PATH?.trim();
  if (
    devDatabase &&
    env.DREAM_DB_PATH === path.join(dataDirectory, "dream.db")
  ) {
    env.DREAM_DB_PATH = desktopDatabasePath(dataDirectory, devDatabase);
  }
}
