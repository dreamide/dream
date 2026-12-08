// @ts-check
// Desktop RouteAdapter for E2EE Dream Relay connections.
//
// Opens one WebSocket to `<relayUrl>/relay/ws/client/<machineId>`, completes
// the X25519 + Ed25519 verified AES-256-GCM handshake directly with the remote
// host, and exposes `fetch` + `openSocket` for host-proxy-routes.js.

import { refused } from "@dream/protocol/host-verification.js";
import { createRelayClientSession } from "@dream/protocol/relay-mux.js";
import WebSocket from "ws";

/**
 * @param {{
 *   getCredentials: () => { relayUrl: string, apiKey: string } | null,
 *   WebSocketImpl?: typeof WebSocket,
 * }} options
 */
export function createRelayRoutes({
  getCredentials,
  WebSocketImpl = WebSocket,
}) {
  /** @type {Set<(reason?: Error) => void>} */
  const activeTeardowns = new Set();

  return {
    /** Closes all open relay route tunnels (e.g. when disconnecting or switching relays). */
    closeAll(reason = "Disconnected from Dream Relay.") {
      const err = new Error(reason);
      for (const close of [...activeTeardowns]) {
        close(err);
      }
      activeTeardowns.clear();
    },
    /**
     * Opens one E2EE relay link to `route.machineId`.
     * @param {{ id: string, kind: "relay", relayUrl: string, machineId: string, publicKey?: string | null, fingerprint?: string | null }} route
     * @param {{
     *   signal: AbortSignal,
     *   expectedIdentity: { hostId: string, fingerprint?: string | null } | null,
     *   onLost: (error?: Error) => void,
     * }} options
     */
    async open(route, { signal, expectedIdentity, onLost }) {
      const creds = getCredentials();
      if (!creds?.apiKey) {
        throw refused(
          "unauthorized",
          "Connect to your Dream Relay in Settings first.",
        );
      }

      let routeOrigin;
      let configuredOrigin;
      try {
        routeOrigin = new URL(route.relayUrl).origin;
        configuredOrigin = new URL(creds.relayUrl).origin;
      } catch {
        throw refused("unauthorized", "Invalid Dream Relay URL.");
      }
      if (routeOrigin !== configuredOrigin) {
        throw refused(
          "unauthorized",
          "This machine belongs to a different relay server than the one configured in Settings.",
        );
      }

      const wsOrigin = routeOrigin.replace(/^http/, "ws");
      const url = `${wsOrigin}/relay/ws/client/${encodeURIComponent(route.machineId)}`;

      /** @type {WebSocket} */
      const ws = new WebSocketImpl(url, {
        headers: { authorization: `Bearer ${creds.apiKey}` },
      });

      let closed = false;
      /** @type {ReturnType<typeof createRelayClientSession> | null} */
      let session = null;

      const teardown = (/** @type {Error | undefined} */ err) => {
        if (closed) return;
        closed = true;
        activeTeardowns.delete(teardown);
        session?.close(err?.message ?? "Relay connection closed.");
        try {
          ws.on("error", () => {});
          if (ws.readyState === 0) ws.terminate();
          else if (ws.readyState === 1) ws.close();
        } catch {
          // Ignore.
        }
      };
      activeTeardowns.add(teardown);

      const onAbort = () => teardown(new Error("Connection cancelled."));
      signal.addEventListener("abort", onAbort, { once: true });

      try {
        await new Promise((resolve, reject) => {
          const onOpen = () => {
            ws.off("error", onError);
            ws.off("close", onCloseBeforeOpen);
            ws.off("unexpected-response", onUnexpected);
            resolve(undefined);
          };
          const onError = (/** @type {Error} */ err) => {
            ws.off("open", onOpen);
            ws.off("close", onCloseBeforeOpen);
            ws.off("unexpected-response", onUnexpected);
            reject(err);
          };
          const onUnexpected = (_req, res) => {
            ws.off("open", onOpen);
            ws.off("error", onError);
            ws.off("close", onCloseBeforeOpen);
            if (res.statusCode === 401 || res.statusCode === 403) {
              reject(
                refused(
                  "unauthorized",
                  "Relay rejected your API key. Check your relay settings.",
                ),
              );
            } else {
              reject(
                new Error(
                  `Relay refused connection (${res.statusCode ?? "unknown"}).`,
                ),
              );
            }
          };
          const onCloseBeforeOpen = (code, buf) => {
            ws.off("open", onOpen);
            ws.off("error", onError);
            ws.off("unexpected-response", onUnexpected);
            const reason = buf ? buf.toString("utf8") : "";
            reject(
              new Error(
                reason ||
                  (code === 4404
                    ? "Machine is offline."
                    : `Relay closed connection (${code}).`),
              ),
            );
          };
          ws.once("open", onOpen);
          ws.once("error", onError);
          ws.once("unexpected-response", onUnexpected);
          ws.once("close", onCloseBeforeOpen);
        });

        signal.throwIfAborted();

        const pinnedIdentity = {
          hostId: expectedIdentity?.hostId ?? route.machineId,
          ...(route.publicKey ? { publicKey: route.publicKey } : {}),
          ...(expectedIdentity?.fingerprint || route.fingerprint
            ? {
                fingerprint:
                  expectedIdentity?.fingerprint ?? route.fingerprint ?? null,
              }
            : {}),
        };

        session = createRelayClientSession({
          machineId: route.machineId,
          expectedIdentity: pinnedIdentity,
          sendFrame: (frame) => {
            if (ws.readyState === 1) ws.send(JSON.stringify(frame));
          },
          onClose: (err) => {
            if (!closed) {
              closed = true;
              try {
                ws.close();
              } catch {
                // Ignore.
              }
              onLost(err);
            }
          },
        });

        ws.on("message", (raw) => {
          try {
            session?.receiveFrame(JSON.parse(String(raw)));
          } catch {
            // Ignore malformed relay frame.
          }
        });

        ws.once("close", (code, buf) => {
          const reason = buf ? buf.toString("utf8") : "";
          const err = new Error(
            reason ||
              (code === 4404
                ? "Machine is offline."
                : `Relay connection closed (${code}).`),
          );
          if (!closed) {
            closed = true;
            session?.close(err.message);
            onLost(err);
          }
        });

        ws.once("error", (err) => {
          if (!closed) {
            closed = true;
            session?.close(err.message);
            onLost(err);
          }
        });

        const verified = await session.ready;
        signal.throwIfAborted();

        const toPath = (/** @type {string} */ input) => {
          if (input.startsWith("/")) return input;
          const parsed = new URL(input);
          return `${parsed.pathname}${parsed.search}`;
        };

        const tunnelFetch = (
          /** @type {string} */ input,
          /** @type {RequestInit} */ init = {},
        ) => session.fetch(toPath(input), init);

        const endpoint = {
          baseUrl: "http://relay.local",
          hostId: verified.hostId,
          fingerprint: verified.fingerprint,
          hostProtocolVersion: verified.hostProtocolVersion,
          version: verified.version,
          fetch: tunnelFetch,
          openSocket: (/** @type {string} */ socketPath) =>
            session.openSocket(socketPath),
        };

        return {
          endpoint,
          request: tunnelFetch,
          close: () => {
            signal.removeEventListener("abort", onAbort);
            teardown();
          },
        };
      } catch (error) {
        signal.removeEventListener("abort", onAbort);
        teardown(error instanceof Error ? error : new Error(String(error)));
        throw error;
      }
    },
  };
}
