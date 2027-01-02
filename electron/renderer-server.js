import { spawn as spawnProcess } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { pipeline } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import {
  createApiSessionToken,
  createServerShutdown,
  stopChildProcess,
} from "@dream/host";
import sirv from "sirv";

function getNodeExecutable() {
  const candidates = [
    process.env.npm_node_execpath,
    process.env.NODE,
    process.env.NODE_BINARY,
    "node",
  ];

  for (const candidate of candidates) {
    const executable = candidate?.trim();
    if (!executable) {
      continue;
    }

    const executableName = path.basename(executable).toLowerCase();
    if (executableName.includes("electron")) {
      continue;
    }

    return executable;
  }

  return "node";
}

/**
 * Forwards an `/api/*` request to the API server. An answer the API cuts
 * short (a chat stream its own proxy dropped) is cut short for the window
 * too, so its reader fails and reconnects instead of waiting forever on a
 * body that will never end; a window that stops reading stops the
 * forwarded request.
 */
function proxyApiRequest(request, response, apiServerPort) {
  const proxyReq = http.request(
    new URL(request.url, `http://127.0.0.1:${apiServerPort}`),
    {
      method: request.method,
      headers: request.headers,
    },
    (proxyRes) => {
      response.writeHead(proxyRes.statusCode, proxyRes.headers);
      pipeline(proxyRes, response, () => {});
    },
  );
  proxyReq.on("error", (error) => {
    console.error("API proxy error:", error);
    if (response.headersSent) {
      response.destroy(error);
      return;
    }
    response.statusCode = 502;
    response.end("API proxy error");
  });
  response.on("close", () => {
    if (!response.writableFinished) proxyReq.destroy();
  });
  request.pipe(proxyReq, { end: true });
}

/**
 * Forwards a WebSocket upgrade for `/api/*` (the host socket) to the API
 * server: replays the handshake there, then pipes the two sockets together.
 */
function proxyApiUpgrade(request, socket, head, apiServerPort) {
  const proxyRequest = http.request({
    headers: request.headers,
    host: "127.0.0.1",
    method: request.method,
    path: request.url,
    port: apiServerPort,
  });

  socket.once("close", () => proxyRequest.destroy());
  proxyRequest.on("upgrade", (proxyResponse, proxySocket, proxyHead) => {
    if (socket.destroyed) return proxySocket.destroy();
    socket.once("close", () => proxySocket.destroy());
    const headerLines = [];
    for (let i = 0; i < proxyResponse.rawHeaders.length; i += 2) {
      headerLines.push(
        `${proxyResponse.rawHeaders[i]}: ${proxyResponse.rawHeaders[i + 1]}`,
      );
    }
    socket.write(
      `HTTP/1.1 ${proxyResponse.statusCode} ${proxyResponse.statusMessage}\r\n${headerLines.join("\r\n")}\r\n\r\n`,
    );
    if (proxyHead?.length) socket.write(proxyHead);
    if (head?.length) proxySocket.write(head);
    proxySocket.pipe(socket);
    socket.pipe(proxySocket);
    proxySocket.on("error", () => socket.destroy());
    socket.on("error", () => proxySocket.destroy());
  });

  proxyRequest.on("response", (proxyResponse) => {
    // The API refused the upgrade (e.g. a bad ticket): pass its answer on.
    socket.end(
      `HTTP/1.1 ${proxyResponse.statusCode} ${proxyResponse.statusMessage}\r\n\r\n`,
    );
    proxyResponse.resume();
  });

  proxyRequest.on("error", () => socket.destroy());
  proxyRequest.end();
}

export function createRendererServerManager({
  apiServerPort,
  appDir,
  developmentRendererUrl,
  internalRendererPort,
  isDevelopment,
  rendererProbeIntervalMs,
  rendererStartupTimeoutMs,
  rendererUrlFromEnv,
  startApi,
  onRendererOutput,
}) {
  let apiSessionToken = createApiSessionToken();

  let rendererUrl = developmentRendererUrl;
  let viteDevProcess = null;
  let stopProductionServer = null;
  /** @type {Promise<unknown> | null} */
  let hostListening = null;

  /**
   * The startup sequence, as far as the window is concerned: the host (on
   * the API port) and the renderer start together, and this resolves when
   * the window can load. Neither needs the other to start. In production
   * the renderer's server holds `/api` until the host listens, so the
   * window loads while the host starts; in development Vite's proxy cannot
   * hold a request, so the window waits for both. `whenHostListening`
   * says when the host listens, or why it did not.
   */
  async function start() {
    if (hostListening) throw new Error("The renderer server already started.");
    hostListening = Promise.resolve().then(() =>
      startApi({ port: apiServerPort, apiToken: apiSessionToken }),
    );
    // Its failure is the caller's to report, through whenHostListening.
    hostListening.catch(() => {});
    const renderer = startRenderer();
    await (isDevelopment ? Promise.all([renderer, hostListening]) : renderer);
  }

  async function startRenderer() {
    if (isDevelopment) {
      rendererUrl = developmentRendererUrl;

      if (rendererUrlFromEnv) {
        return;
      }

      const projectRoot = path.resolve(appDir, "..");
      const viteCli = path.join(
        projectRoot,
        "node_modules",
        "vite",
        "bin",
        "vite.js",
      );

      viteDevProcess = spawnProcess(
        getNodeExecutable(),
        [
          viteCli,
          "--host",
          "127.0.0.1",
          "--port",
          String(internalRendererPort),
          "--strictPort",
        ],
        {
          cwd: projectRoot,
          env: {
            ...process.env,
            BROWSER: "none",
            ELECTRON_API_PORT: String(apiServerPort),
            ELECTRON_INTERNAL_PORT: String(internalRendererPort),
            FORCE_COLOR: "1",
          },
          stdio: onRendererOutput ? ["ignore", "pipe", "pipe"] : "inherit",
        },
      );

      if (onRendererOutput) {
        for (const [stream, output] of [
          [viteDevProcess.stdout, process.stdout],
          [viteDevProcess.stderr, process.stderr],
        ]) {
          stream.on("data", (chunk) => {
            output.write(chunk);
            onRendererOutput(chunk.toString("utf8"));
          });
        }
      }

      viteDevProcess.on("error", (error) => {
        console.error("Failed to start Vite dev server:", error);
      });

      viteDevProcess.on("close", (code, signal) => {
        console.log(
          `Vite dev server exited (code: ${code ?? "null"}, signal: ${signal ?? "null"}).`,
        );
      });

      const startTime = Date.now();
      let lastError = "not started";

      while (Date.now() - startTime < rendererStartupTimeoutMs) {
        if (
          !viteDevProcess ||
          typeof viteDevProcess.exitCode === "number" ||
          viteDevProcess.signalCode
        ) {
          throw new Error("Vite dev server exited before it became ready.");
        }

        try {
          const response = await fetch(rendererUrl);
          if (response.ok) {
            return;
          }
          lastError = `HTTP ${response.status}`;
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }

        await sleep(rendererProbeIntervalMs);
      }

      throw new Error(
        `Timed out waiting for renderer on ${rendererUrl} after ${rendererStartupTimeoutMs}ms (last error: ${lastError}).`,
      );
    }

    const distPath = path.join(appDir, "..", "dist");
    const sirvHandler = sirv(distPath, {
      single: true,
      dev: false,
    });

    const productionHttpServer = http.createServer((request, response) => {
      if (request.url?.startsWith("/api")) {
        // Held, unread, until the host listens.
        hostListening.then(
          () => proxyApiRequest(request, response, apiServerPort),
          () => {
            response.statusCode = 502;
            response.end("The local host did not start.");
          },
        );
        return;
      }

      sirvHandler(request, response, () => {
        response.statusCode = 404;
        response.end("Not found");
      });
    });

    stopProductionServer = createServerShutdown(productionHttpServer);
    productionHttpServer.on("upgrade", (request, socket, head) => {
      if (request.url?.startsWith("/api")) {
        socket.on("error", () => socket.destroy());
        hostListening.then(
          () => {
            if (!socket.destroyed)
              proxyApiUpgrade(request, socket, head, apiServerPort);
          },
          () => socket.destroy(),
        );
        return;
      }
      socket.destroy();
    });

    await new Promise((resolve, reject) => {
      productionHttpServer.once("error", reject);
      productionHttpServer.listen(internalRendererPort, "127.0.0.1", resolve);
    });

    rendererUrl = `http://127.0.0.1:${internalRendererPort}`;
  }

  async function stop() {
    if (viteDevProcess) {
      await stopChildProcess(viteDevProcess);
      viteDevProcess = null;
    }

    const shutdown = stopProductionServer;
    stopProductionServer = null;
    await shutdown?.();
  }

  return {
    getApiServerPort: () => apiServerPort,
    getApiSessionToken: () => apiSessionToken,
    // A request left over from the previous page cannot reach the next Host.
    async attach(host) {
      apiSessionToken = createApiSessionToken();
      hostListening = host.listen({
        port: apiServerPort,
        apiToken: apiSessionToken,
      });
      await hostListening;
    },
    getInternalRendererPort: () => internalRendererPort,
    getUrl: () => rendererUrl,
    start,
    stop,
    /** Resolves when the host listens; rejects with why it could not. */
    whenHostListening: () => {
      if (!hostListening)
        throw new Error("The renderer server has not started.");
      return hostListening;
    },
  };
}
