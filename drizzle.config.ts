import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  out: "./packages/host/src/drizzle",
  schema: "./packages/host/src/db/schema.ts",
});
