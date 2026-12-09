import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { devInspectionPlugin } from "./scripts/dev-vite-plugin.mjs";

const parsePort = (value: string | undefined, fallback: number) => {
  const port = Number(value);
  return Number.isInteger(port) && port > 0 && port <= 65_535 ? port : fallback;
};

const devServerPort = parsePort(process.env.ELECTRON_INTERNAL_PORT, 3210);
const apiServerPort = parsePort(process.env.ELECTRON_API_PORT, 3211);

export default defineConfig({
  plugins: [react(), devInspectionPlugin()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    port: devServerPort,
    strictPort: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${apiServerPort}`,
        changeOrigin: true,
        // The terminal socket (/api/terminal-socket) is a WebSocket.
        ws: true,
        // An answer the API cuts short (a chat stream its own proxy dropped)
        // is cut short for the window too, as the packaged app's proxy does
        // (electron/renderer-server.js): its reader fails and reconnects
        // instead of waiting forever on a body that will never end.
        configure: (proxy) => {
          proxy.on("proxyRes", (proxyRes, _request, response) => {
            proxyRes.on("close", () => {
              if (!proxyRes.complete) response.destroy();
            });
          });
        },
      },
    },
  },
  worker: {
    // ES module workers allow dynamic Shiki grammar imports inside @pierre/diffs'
    // worker to code-split on demand instead of inlining all ~300 grammars into
    // a single monolithic 11 MB IIFE bundle per worker.
    format: "es",
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Keep Rolldown's default recursive dependency capture. Splitting Streamdown
    // and Mermaid without their dependencies creates a circular production graph.
  },
});
