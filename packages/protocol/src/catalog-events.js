// @ts-check
// The catalog channel's event kinds: every change to a Host's catalog that
// its clients are told of, on the host socket and as the Hub API's
// server-sent events. Each kind's fields are its type in
// types/catalog-events.ts. A Host publishes no other kind; a client ignores
// a kind it does not know, so a new kind needs only a capability.

export const CATALOG_EVENT_KINDS = Object.freeze(
  /** @type {const} */ ([
    "changes",
    "queue",
    "transcript",
    "turn",
    "approval",
    "bots",
    "botSchedules",
    "botNotifications",
    "hostSettings",
  ]),
);

/**
 * Whether `kind` is a catalog event kind this Protocol knows.
 * @param {unknown} kind
 * @returns {kind is (typeof CATALOG_EVENT_KINDS)[number]}
 */
export const isCatalogEventKind = (kind) =>
  CATALOG_EVENT_KINDS.includes(/** @type {never} */ (kind));
