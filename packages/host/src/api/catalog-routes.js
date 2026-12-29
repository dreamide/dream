// The host catalog over the host's API: read it, change it a set at a
// time, and read or replace a chat's transcript. Changes are announced on
// the host socket's catalog channel (host/catalog.js). The client that made
// a change names itself in the client id header, so its own echo can be
// told apart.

import { CHAT_PROMPT_LIMIT } from "@dream/protocol/catalog-entries.js";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import {
  CLIENT_ID_HEADER,
  catalogChangesRequestSchema,
  catalogListRequestSchema,
  catalogSearchRequestSchema,
  catalogTranscriptPageSchema,
  catalogTranscriptRequestSchema,
  catalogTranscriptSaveRequestSchema,
  htmlDocumentRequestSchema,
} from "@dream/protocol/schemas/catalog.js";
import { kindsView } from "../host/catalog-view.js";
import { handleJsonRoute, RouteError } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

/**
 * @param {import("hono").Hono} app
 * @param {ReturnType<typeof import("../host/catalog.js").createHostCatalog>} catalog
 * @param {{ describeHost?: () => object }} [options]
 *   `describeHost`: the host's descriptor (identity and protocol), listed
 *   with the catalog as `host` so a client checks whose catalog it is in
 *   the same response it applies.
 */
export function registerCatalogRoutes(app, catalog, { describeHost } = {}) {
  registerRoute(app, HOST_ROUTES.htmlDocument, (c) =>
    handleJsonRoute(
      c,
      htmlDocumentRequestSchema,
      async (request) => {
        const document = await catalog.htmlDocument(request);
        if (!document) throw new RouteError("Document not found.", 404);
        c.header("Cache-Control", "no-store");
        c.header("X-Content-Type-Options", "nosniff");
        return document;
      },
      { errorStatus: 500 },
    ),
  );
  registerRoute(app, HOST_ROUTES.catalogTranscriptPage, (c) =>
    handleJsonRoute(c, catalogTranscriptPageSchema, async (data) =>
      catalog.transcriptPageJson
        ? c.body(await catalog.transcriptPageJson(data), 200, {
            "Content-Type": "application/json",
          })
        : catalog.transcriptPage(data),
    ),
  );
  const origin = (c) => c.req.header(CLIENT_ID_HEADER) ?? null;

  registerRoute(app, HOST_ROUTES.catalog, (c) =>
    handleJsonRoute(
      c,
      catalogListRequestSchema,
      async ({ kinds }) => ({
        ...(await catalog.list({ view: kindsView(kinds) })),
        ...(describeHost ? { host: describeHost() } : {}),
      }),
      { missingBody: {} },
    ),
  );

  registerRoute(app, HOST_ROUTES.catalogChanges, (c) =>
    handleJsonRoute(
      c,
      catalogChangesRequestSchema,
      async (changes) => {
        for (const row of [
          ...(changes.projects ?? []),
          ...(changes.chats ?? []),
        ]) {
          for (const key of ["defaultChatPrompt", "chatPrompt"]) {
            const value = Reflect.get(row, key);
            if (
              value !== undefined &&
              (typeof value !== "string" || value.length > CHAT_PROMPT_LIMIT)
            )
              throw new RouteError("Invalid or oversized chat prompt.", 400);
          }
        }
        const result = await catalog.applyChanges(changes, {
          origin: origin(c),
        });
        if (result.busyProjectId)
          throw new RouteError(
            "Stop pending work before deleting this project.",
            409,
          );
        return result;
      },
      { errorStatus: 500 },
    ),
  );

  // The transcript's JSON as stored, sent without parsing it here.
  registerRoute(app, HOST_ROUTES.catalogTranscript, (c) =>
    handleJsonRoute(c, catalogTranscriptRequestSchema, async ({ chatId }) =>
      c.body(await catalog.getTranscriptJson(chatId), 200, {
        "Content-Type": "application/json",
      }),
    ),
  );

  registerRoute(app, HOST_ROUTES.catalogSearch, (c) =>
    handleJsonRoute(c, catalogSearchRequestSchema, ({ limit, query }) =>
      catalog.search(query, { limit }),
    ),
  );

  registerRoute(app, HOST_ROUTES.saveCatalogTranscript, (c) =>
    handleJsonRoute(
      c,
      catalogTranscriptSaveRequestSchema,
      async ({ chatId, messages, mergeOnly }) => ({
        saved: await catalog.saveTranscript(chatId, messages, {
          mergeOnly,
          origin: origin(c),
        }),
      }),
      { errorStatus: 500 },
    ),
  );
}
