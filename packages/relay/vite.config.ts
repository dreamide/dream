import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const repoRoot = path.resolve(import.meta.dirname, "../..");
const relayPort = Number(process.env.DREAM_RELAY_PORT || 4100);
const webPort = Number(process.env.DREAM_WEB_PORT || 4173);

export default defineConfig({
  root: repoRoot,
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(repoRoot, "src"),
    },
  },
  server: {
    port: webPort,
    strictPort: true,
    proxy: {
      "/relay": {
        target: `http://127.0.0.1:${relayPort}`,
        changeOrigin: true,
        ws: true,
      },
    },
  },
  worker: {
    format: "es",
  },
  build: {
    outDir: path.resolve(repoRoot, "dist"),
    emptyOutDir: true,
  },
});
