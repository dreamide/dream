// Requests for a project on another host, through this one. The renderer
// only ever talks to the local API; a request for host H goes to
// `/api/hosts/H/<route>`, and is forwarded to H's own API as `/api/<route>`
// over H's connection (an SSH port forward), carrying H's token, which
// never reaches the renderer. Streams pass through as they are (agent
// turns, raw files). The host socket is proxied as a WebSocket the same
// way; the one-time ticket in its URL is H's, issued by H through the
// forwarded ticket route, so H checks it.

import { describeFetchError } from "@dream/protocol/fetch-error.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { Agent } from "undici";
import WebSocket from "ws";
import { registerRoute } from "./shared/register-route.js";
import { API_SESSION_TOKEN_HEADER } from "./shared/session-token.js";

// What comes before and after the host's id in a proxied path, from the
// route table's proxied host socket (`/api/hosts/:hostId/host-socket`).
const [HOST_PROXY_PREFIX, HOST_SOCKET_SUFFIX] =
  HOST_ROUTES.hostProxySocket.path.split(":hostId");

/** Whether `path` is a proxied host socket (exempt from the token guard). */
export const isProxiedHostSocketPath = (path) =>
  path.startsWith(HOST_PROXY_PREFIX) &&
  path.endsWith(HOST_SOCKET_SUFFIX) &&
  path.slice(HOST_PROXY_PREFIX.length, -HOST_SOCKET_SUFFIX.length).length > 0 &&
  !path
    .slice(HOST_PROXY_PREFIX.length, -HOST_SOCKET_SUFFIX.length)
    .includes("/");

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

const splitRoute = (path, hostId) =>
  `/api${path.slice(`${HOST_PROXY_PREFIX}${hostId}`.length)}`;

/**
 * @param {import("hono").Hono} app
 * @param {{
 *   resolveHost: (hostId: string) => { baseUrl: string, token: string } | null,
 *   upgradeWebSocket?: Function,
 *   fetchImpl?: typeof fetch,
 * }} options
 *   `resolveHost`: a connected host's forwarded endpoint, or null.
 */
export function registerHostProxyRoutes(
  app,
  { resolveHost, upgradeWebSocket, fetchImpl },
) {
  registerEndpointProxyRoutes(app, {
    fetchImpl,
    resolveEndpoint: (c) => resolveHost(c.req.param("hostId")),
    route: HOST_ROUTES.hostProxy,
    socketRoute: HOST_ROUTES.hostProxySocket,
    targetPath: (c) => splitRoute(c.req.path, c.req.param("hostId")),
    upgradeWebSocket,
  });
}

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
 * Shared HTTP/stream and socket forwarding for SSH routes and desktop attach.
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
            if (typeof endpoint.openSocket === "function") {
              const ticket = c.req.query("ticket");
              const socketPath = ticket
                ? `${HOST_ROUTES.hostSocket.path}?ticket=${encodeURIComponent(ticket)}`
                : HOST_ROUTES.hostSocket.path;
              const tunneled = endpoint.openSocket(socketPath);
              remote = tunneled;
              tunneled.onopen = () => {
                pendingBytes = 0;
                for (const text of pending.splice(0)) tunneled.send(text);
              };
              tunneled.onmessage = (ev) => {
                try {
                  ws.send(String(ev.data));
                } catch {
                  // Socket already closing.
                }
              };
              tunneled.onclose = () => ws.close();
              tunneled.onerror = () => {
                onEndpointError?.();
                ws.close();
              };
              return;
            }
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
