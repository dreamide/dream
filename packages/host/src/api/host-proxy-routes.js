import { describeFetchError } from "@dream/protocol/fetch-error.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { Agent } from "undici";
import WebSocket from "ws";
import { registerRoute } from "./shared/register-route.js";
import { API_SESSION_TOKEN_HEADER } from "./shared/session-token.js";

// Hop-by-hop headers, and what the forwarded request sets itself.
const DROPPED_REQUEST_HEADERS = new Set([
  "connection",
  "content-length",
  "host",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "authorization",
  "cookie",
  "origin",
  "sec-fetch-site",
  "x-forwarded-host",
  "x-forwarded-proto",
  API_SESSION_TOKEN_HEADER,
]);
const DROPPED_RESPONSE_HEADERS = new Set([
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "transfer-encoding",
  "set-cookie",
]);

// A forwarded stream may say nothing for as long as its turn does (an agent
// waiting on a background task). fetch's default gives up on a body that is
// silent for five minutes, which would cut a running turn's stream; here the
// client decides how long to wait.
const forwardDispatcher = new Agent({ bodyTimeout: 0 });
const forwardFetch = (input, init) =>
  fetch(input, { ...init, dispatcher: forwardDispatcher });

const MAX_PENDING_WS_MESSAGES = 256;
const MAX_PENDING_WS_BYTES = 1_048_576;

/**
 * Shared HTTP/stream and socket forwarding for the desktop’s selected Host.
 * `route` forwards requests and `socketRoute` the host socket, each
 * `{ method, path }` (a route table row, or the desktop edge's own).
 */
export function registerEndpointProxyRoutes(
  app,
  {
    route,
    socketRoute,
    targetPath,
    resolveEndpoint,
    onEndpointError,
    upgradeWebSocket,
    fetchImpl = forwardFetch,
  },
) {
  if (upgradeWebSocket) {
    registerRoute(
      app,
      socketRoute,
      async (c, next) => {
        const endpoint = await resolveEndpoint(c);
        if (!endpoint) return c.text("Host is not connected.", 503);
        c.set("proxyEndpoint", endpoint);
        return next();
      },
      upgradeWebSocket((c) => {
        const endpoint = c.get("proxyEndpoint");
        const remoteUrl = `${endpoint.baseUrl.replace(/^http/, "ws")}${HOST_ROUTES.hostSocket.path}?ticket=${encodeURIComponent(c.req.query("ticket") ?? "")}`;
        let remote = null;
        let closed = false;
        const pending = [];
        let pendingBytes = 0;
        return {
          onOpen: (_event, ws) => {
            remote = new WebSocket(remoteUrl, endpoint.socketOptions);
            remote.on("open", () => {
              pendingBytes = 0;
              for (const text of pending.splice(0)) remote.send(text);
            });
            remote.on("message", (data) => {
              try {
                ws.send(String(data));
              } catch {
                // Socket already closing.
              }
            });
            remote.on("close", () => ws.close());
            remote.on("error", () => {
              if (!closed) onEndpointError?.();
              ws.close();
            });
            remote.on("unexpected-response", (_req, res) => {
              res.resume();
              ws.close();
            });
          },
          onMessage: (event) => {
            if (typeof event.data !== "string") return;
            if (remote?.readyState === WebSocket.OPEN) {
              remote.send(event.data);
              return;
            }
            if (
              pending.length >= MAX_PENDING_WS_MESSAGES ||
              pendingBytes + event.data.length > MAX_PENDING_WS_BYTES
            ) {
              return;
            }
            pending.push(event.data);
            pendingBytes += event.data.length;
          },
          onClose: () => {
            closed = true;
            pending.length = 0;
            pendingBytes = 0;
            remote?.close();
          },
          onError: () => {
            closed = true;
            pending.length = 0;
            pendingBytes = 0;
            remote?.close();
          },
        };
      }),
    );
  }

  registerRoute(app, route, async (c) => {
    const endpoint = await resolveEndpoint(c);
    if (!endpoint) {
      return c.text("Host is not connected.", 503);
    }

    const incoming = new URL(c.req.url);
    const target = `${endpoint.baseUrl}${targetPath(c)}${incoming.search}`;
    const headers = new Headers();
    for (const [name, value] of c.req.raw.headers) {
      if (!DROPPED_REQUEST_HEADERS.has(name.toLowerCase())) {
        headers.set(name, value);
      }
    }
    if (endpoint.token) headers.set(API_SESSION_TOKEN_HEADER, endpoint.token);

    const method = c.req.method;
    const hasBody = method !== "GET" && method !== "HEAD";
    let upstream;
    try {
      upstream = await (endpoint.fetch ?? fetchImpl)(target, {
        body: hasBody ? c.req.raw.body : undefined,
        duplex: hasBody ? "half" : undefined,
        headers,
        method,
        redirect: "manual",
        // A client that goes away stops the forwarded request (a turn on the
        // host carries on regardless: it is detached there).
        signal: c.req.raw.signal,
      });
    } catch (error) {
      if (!c.req.raw.signal.aborted) onEndpointError?.();
      return c.text(
        `Host could not be reached: ${describeFetchError(error)}`,
        502,
      );
    }
    if (upstream.status === 401) {
      onEndpointError?.();
    }

    const responseHeaders = new Headers();
    for (const [name, value] of upstream.headers) {
      if (!DROPPED_RESPONSE_HEADERS.has(name.toLowerCase())) {
        responseHeaders.set(name, value);
      }
    }
    return new Response(upstream.body, {
      headers: responseHeaders,
      status: upstream.status,
      statusText: upstream.statusText,
    });
  });
}
