// @ts-check
// The host socket's channels and the message types each side sends on them.
// One WebSocket per client per Host carries every kind of live traffic;
// each message names its `channel` and `type`, and its fields are its type
// in types/host-socket.ts. A side drops a channel or type it does not know.
//
//   terminal   terminal output and status; a client's input, resizes,
//              acknowledgements, and a fresh client's discovery
//   catalog    the Host catalog's changes (catalog-events.js)
//   browser    agents' browser tool calls, run in a client's window
//   host       the socket's own: a (re)connecting client's resume

export const TERMINAL_CHANNEL = "terminal";
export const CATALOG_CHANNEL = "catalog";
export const BROWSER_CHANNEL = "browser";
export const HOST_CHANNEL = "host";

export const HOST_SOCKET_MESSAGES = Object.freeze({
  [TERMINAL_CHANNEL]: Object.freeze({
    toClient: Object.freeze(/** @type {const} */ (["data", "status"])),
    toHost: Object.freeze(
      /** @type {const} */ (["input", "resize", "ack", "discover"]),
    ),
  }),
  [CATALOG_CHANNEL]: Object.freeze({
    toClient: Object.freeze(/** @type {const} */ (["event", "reset"])),
    toHost: Object.freeze(/** @type {const} */ ([])),
  }),
  [BROWSER_CHANNEL]: Object.freeze({
    toClient: Object.freeze(/** @type {const} */ (["call"])),
    toHost: Object.freeze(
      /** @type {const} */ (["projects", "result", "error"]),
    ),
  }),
  [HOST_CHANNEL]: Object.freeze({
    toClient: Object.freeze(/** @type {const} */ ([])),
    toHost: Object.freeze(/** @type {const} */ (["resume"])),
  }),
});
