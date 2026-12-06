// The host socket over HTTP: a guarded JSON route that issues a one-time
// ticket, and the WebSocket upgrade that redeems it. A browser WebSocket
// cannot send the API token header, so the ticket stands in for it, and
// the socket path is exempt from the /api/* token guard (app.js).
// What travels on the socket: host-socket/host-socket.js.
//
// A ticket is bound to whoever asked for it (the request's `principal`,
// set by the listener's guard): a paired device's socket may send only what
// its scopes allow, is refused if its session ended before the ticket was
// redeemed, and closes when the session is revoked.
//
// The ticket request names the Project kinds the client shows
// (shared/project-kinds.js); its socket's catalog channel carries only
// those (host/catalog-view.js). A client that names none gets the kinds
// every client released before kinds expects.
import { z } from "zod";
import { grantOf } from "../host/auth/grants.js";
import { LOCAL_PRINCIPAL } from "../host/auth/host-auth.js";
import { allowsSocketMessage } from "../host/auth/route-policy.js";
import { grantView, kindsView } from "../host/catalog-view.js";
import { HOST_ROUTES } from "../shared/host-routes.js";
import { isClientKind } from "../shared/project-kinds.js";
import { handleJsonRoute } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

export const HOST_SOCKET_PATH = HOST_ROUTES.hostSocket.path;

/** The Project kinds a client shows: kinds, and `folder` for none. */
export const clientKindsSchema = z
  .array(z.string().refine(isClientKind, "Expected a Project kind."))
  .max(100);

export const hostSocketTicketRequestSchema = z
  .object({ kinds: clientKindsSchema.optional() })
  .passthrough();

/**
 * @param {import("hono").Hono} app
 * @param {{
 *   socket: { connect: (client: { send: (text: string) => void }, options?: { allows?: (channel: string, message: object) => boolean, view?: import("../host/catalog-view.js").CatalogView }) => { receive: (text: string) => void, close: () => void } },
 *   tickets: { issue: (holder: object) => string, redeem: (ticket: unknown) => any },
 *   auth?: { isActive: (principal: any) => boolean, track: (principal: any, close: () => void) => () => void } | null,
 *   upgradeWebSocket?: Function,
 * }} options
 *   `upgradeWebSocket` is the server's upgrade helper; without it only the
 *   ticket route is registered (route tests have no server). `auth`: the
 *   host's device sessions (host/auth/host-auth.js); without it every
 *   socket is the local operator's.
 */
export function registerHostSocketRoutes(
  app,
  { socket, tickets, auth = null, upgradeWebSocket },
) {
  registerRoute(app, HOST_ROUTES.hostSocketTicket, (c) =>
    handleJsonRoute(
      c,
      hostSocketTicketRequestSchema,
      ({ kinds }) => ({
        ticket: tickets.issue({
          kinds,
          principal: c.get("principal") ?? LOCAL_PRINCIPAL,
        }),
      }),
      { missingBody: {} },
    ),
  );

  if (!upgradeWebSocket) return;

  registerRoute(
    app,
    HOST_ROUTES.hostSocket,
    (c, next) => {
      const redeemed = tickets.redeem(c.req.query("ticket"));
      const principal = redeemed?.principal;
      if (!principal || (auth && !auth.isActive(principal))) {
        return c.text("Unauthorized", 401);
      }
      c.set("socketPrincipal", principal);
      // An App token's socket carries only what its Grant reaches.
      c.set(
        "socketView",
        grantView(kindsView(redeemed.kinds), grantOf(principal)),
      );
      return next();
    },
    upgradeWebSocket((c) => {
      const principal = c.get("socketPrincipal");
      const view = c.get("socketView");
      let connection = null;
      let untrack = () => {};
      const close = () => {
        untrack();
        connection?.close();
        connection = null;
      };
      return {
        onOpen: (_event, ws) => {
          connection = socket.connect(
            { send: (text) => ws.send(text) },
            principal.kind === "local"
              ? { view }
              : {
                  allows: (channel, message) =>
                    allowsSocketMessage(principal.scopes, channel, message),
                  view,
                },
          );
          // Revoking the session closes the socket (4401: unauthorized).
          untrack =
            auth?.track(principal, () => ws.close(4401, "Revoked")) ?? untrack;
        },
        onMessage: (event) => {
          if (typeof event.data === "string") connection?.receive(event.data);
        },
        onClose: close,
        onError: close,
      };
    }),
  );
}
