// The Hub API's HTTP binding: each Operation (operations.js) at its row of
// the route table, through the JSON route handler. Its input is the route's
// path parameters, its query and its JSON body as one object; a success is
// JSON (or the stream an Operation answers with), a refusal plain text
// with its status, as every route answers.
//
// Events (`events.subscribe`) are the catalog channel as server-sent
// events: the host socket's catalog messages, resumed from the caller's
// cursor, each sent with its cursor as the event id.
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { grantOf, reachesAll } from "../../host/auth/grants.js";
import { LOCAL_PRINCIPAL } from "../../host/auth/host-auth.js";
import { hasScope } from "../../host/auth/scopes.js";
import { grantView, kindsView } from "../../host/catalog-view.js";
import { HOST_ROUTES } from "../../shared/host-routes.js";
import { CLIENT_ID_HEADER } from "../catalog-routes.js";
import { CATALOG_CHANNEL } from "../host-socket/catalog-events.js";
import { HOST_CHANNEL } from "../host-socket/host-socket.js";
import { handleJsonRoute } from "../shared/json-route.js";
import { registerRoute } from "../shared/register-route.js";
import { HUB_OPERATIONS } from "./operations.js";

/** How often an idle event stream says it is still there. */
const KEEPALIVE_MS = 15_000;

/** A view of every Project, whatever its kind. */
const EVERY_KIND = Object.freeze({ sees: () => true });

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** `epoch:seq` as the catalog channel's cursor, or null. */
const parseCursor = (value) => {
  if (typeof value !== "string") return null;
  const at = value.lastIndexOf(":");
  const seq = Number(value.slice(at + 1));
  return at > 0 && Number.isSafeInteger(seq)
    ? { epoch: value.slice(0, at), seq }
    : null;
};

/**
 * A request's JSON body: `{}` when it has none; null when it is not a JSON
 * object, which is refused rather than read as no input (a finish with no
 * options merges and removes).
 * @param {import("hono").Context} c
 */
const readBody = async (c) => {
  const text = await c.req.text();
  if (!text.trim()) return {};
  try {
    const body = JSON.parse(text);
    return isRecord(body) ? body : null;
  } catch {
    return null;
  }
};

/**
 * The catalog channel as server-sent events, from `cursor` on: each event
 * as `event`, a `reset` when the cursor cannot be resumed. A comment line
 * every so often keeps an idle stream open through proxies.
 * @param {import("hono").Context} c
 * @param {ReturnType<typeof import("../host-socket/host-socket.js").createHostSocket>} socket
 * @param {{ cursor: string | null, kinds: string[] | null, grant: ReturnType<typeof grantOf> }} options
 */
const streamCatalogEvents = (c, socket, { cursor, kinds, grant }) =>
  streamSSE(c, async (stream) => {
    /** @type {any[]} */
    const pending = [];
    let wake = () => {};
    const connection = socket.connect(
      {
        send: (text) => {
          let message;
          try {
            message = JSON.parse(text);
          } catch {
            return;
          }
          if (message?.channel !== CATALOG_CHANNEL) return;
          pending.push(message);
          wake();
        },
      },
      {
        allows: (channel) => channel === CATALOG_CHANNEL,
        view: grantView(kinds?.length ? kindsView(kinds) : EVERY_KIND, grant),
      },
    );
    stream.onAbort(() => {
      connection.close();
      wake();
    });
    connection.receive(
      JSON.stringify({
        channel: HOST_CHANNEL,
        cursors: {
          [CATALOG_CHANNEL]: parseCursor(
            cursor ?? c.req.header("last-event-id") ?? null,
          ),
        },
        type: "resume",
      }),
    );
    try {
      while (!stream.aborted) {
        while (pending.length > 0 && !stream.aborted) {
          const message = pending.shift();
          await stream.writeSSE({
            data: JSON.stringify(
              message.type === "event"
                ? {
                    epoch: message.epoch,
                    event: message.event,
                    seq: message.seq,
                  }
                : { epoch: message.epoch, seq: message.seq },
            ),
            event: message.type,
            id: `${message.epoch}:${message.seq}`,
          });
        }
        // Closed while an event was being written: nothing will wake it.
        if (stream.aborted) break;
        const idle = await new Promise((resolve) => {
          const timer = setTimeout(() => resolve(true), KEEPALIVE_MS);
          wake = () => {
            clearTimeout(timer);
            resolve(false);
          };
        });
        wake = () => {};
        if (idle && !stream.aborted) await stream.write(": keepalive\n\n");
      }
    } finally {
      connection.close();
    }
  });

/**
 * @param {import("hono").Hono} app
 * @param {{
 *   hub: ReturnType<typeof import("../../host/hub.js").createHub>,
 *   hostSocket?: { socket?: ReturnType<typeof import("../host-socket/host-socket.js").createHostSocket> } | null,
 * }} services
 */
export const registerHubRoutes = (app, { hub, hostSocket = null }) => {
  for (const operation of HUB_OPERATIONS) {
    registerRoute(app, HOST_ROUTES[operation.route], async (c) => {
      const principal = c.get("principal") ?? LOCAL_PRINCIPAL;
      const body = await readBody(c);
      if (!body) return c.text("The body must be a JSON object.", 400);
      const input = z
        .unknown()
        .transform(() => ({
          ...c.req.query(),
          ...body,
          ...c.req.param(),
        }))
        .pipe(operation.input);
      const grant = grantOf(principal);
      return handleJsonRoute(
        c,
        input,
        async (data) => {
          // What the Operation names must be in the caller's reach.
          await hub.assertReach(operation.reach, data, grant);
          const result = await operation.run(hub, data, {
            grant,
            // Host secrets reach every Project's runs: only a Grant that
            // reaches every Project reads them.
            mayManage:
              hasScope(principal.scopes ?? [], "manage") && reachesAll(grant),
            origin: c.req.header(CLIENT_ID_HEADER) ?? null,
            principal,
            signal: c.req.raw.signal,
            streamEvents: hostSocket?.socket
              ? (options) =>
                  streamCatalogEvents(
                    c,
                    /** @type {any} */ (hostSocket.socket),
                    { ...options, grant },
                  )
              : undefined,
          });
          return result instanceof Response || !operation.status
            ? result
            : c.json(result, /** @type {any} */ (operation.status));
        },
        // The body is read above; what handleJsonRoute reads again is unused.
        { errorMessage: `${operation.name} failed.`, missingBody: null },
      );
    });
  }
};
