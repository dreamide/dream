// Shared persistence and catalog-event seam for the Host's domain stores.
//
// Reads go through the read pool (or this thread's connection in tests),
// writes through the save queue, and published events flow through the Host
// socket's catalog channel. The Host creates the CatalogIndex and hands it to
// both the state bus and the socket's catalog channel (defaulting inside the
// bus when none is passed) so Grant authorization and catalog reads never
// depend on the WebSocket transport.
import { getPersistedStateDatabase } from "../persisted-state.js";
import { catalogReads } from "./catalog-store.js";
import { createCatalogIndex } from "./catalog-view.js";

/**
 * Reads on this thread's own connection: for a store given no reader
 * (route tests), never for a host serving clients.
 */
const inThreadReader = {
  read: async (type, payload = {}) =>
    catalogReads[type](getPersistedStateDatabase(), payload),
};

/**
 * @param {{
 *   events: { publish: (event: object) => void, subscribe?: (listener: (event: Record<string, unknown>) => void) => () => void, index?: ReturnType<typeof createCatalogIndex> },
 *   getWriter: () => import("../storage/save-queue.js").StateWriter,
 *   getReader?: () => { read: (type: string, payload?: object) => Promise<any> },
 *   index?: ReturnType<typeof createCatalogIndex>,
 * }} options
 */
export function createHostStateBus({
  events,
  getWriter,
  getReader = () => inThreadReader,
  index = events?.index ?? createCatalogIndex(),
}) {
  return {
    /** The Host's authoritative in-memory CatalogIndex. */
    index,

    /** Runs a named catalog read on the read pool. */
    read: (type, payload) => getReader().read(type, payload),

    /** Runs a named state write on the save queue. */
    write: (name, payload) => getWriter().write(name, payload),

    /** Resolves once all writes queued before this call have committed. */
    settled: () => getWriter().settled(),

    /**
     * Publishes a catalog event and guarantees the Host's CatalogIndex stays
     * current even when `events` is a plain test double without `catalog-events`.
     * @param {{ kind: string } & Record<string, unknown>} event
     */
    publish(event) {
      if (events.index !== index) index.observe(event);
      events.publish(event);
    },

    /** Subscribes to every published catalog event, unfiltered. */
    subscribe: (listener) => events.subscribe?.(listener) ?? (() => {}),
  };
}
