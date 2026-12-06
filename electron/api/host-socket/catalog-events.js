// The catalog channel of the host socket: changes to the host catalog
// (projects, chats, turns) as an ordered log, so every client hears about a
// change whoever made it.
//
// Each event is stamped with the host's `epoch` (random per host process)
// and a `seq` that increases by one. A client keeps the last {epoch, seq} it
// saw and sends it when it reconnects. The host replays what came after it
// while that is still retained; otherwise (a new client, a restarted host,
// a cursor older than what is kept) it answers `reset` with the current
// cursor, and the client refetches the catalog over the JSON routes and
// carries on from there. Applying an event the refetch already reflected
// must be harmless.
//
// Each client is sent only what its view shows (host/catalog-view.js): the
// Projects of the kinds it named, their chats and the events about them. An
// event about nothing it sees is not sent to it at all; its seq is skipped.
//
// Messages, all with `channel: "catalog"`:
//   host -> client   event {epoch, seq, event}
//                    reset {epoch, seq}
// Its resume cursor: {epoch, seq} or null.
import { randomUUID } from "node:crypto";
import { isCatalogEventKind } from "@dream/protocol/catalog-events.js";
import { CATALOG_CHANNEL } from "@dream/protocol/host-socket-messages.js";
import {
  createCatalogIndex,
  DEFAULT_CATALOG_VIEW,
  filterCatalogEvent,
} from "../../host/catalog-view.js";

export { CATALOG_CHANNEL };
export const CATALOG_EVENTS_RETAINED = 1000;

/**
 * @typedef {import("../../host/catalog-view.js").CatalogView} CatalogView
 */

/**
 * @param {{
 *   broadcast: (messageFor: (view: CatalogView) => object | null) => void,
 *   viewOf?: (client: unknown) => CatalogView,
 *   index?: ReturnType<typeof createCatalogIndex>,
 *   retain?: number,
 *   epoch?: string,
 * }} options
 *   `broadcast`: sends each client the message `messageFor` makes for its
 *   view, when there is one. `viewOf`: a resuming client's view.
 *   `index`: the catalog index the events are filtered with.
 */
export function createCatalogEvents({
  broadcast,
  viewOf = () => DEFAULT_CATALOG_VIEW,
  index = createCatalogIndex(),
  retain = CATALOG_EVENTS_RETAINED,
  epoch = randomUUID(),
}) {
  /** @type {{ seq: number, event: Record<string, unknown>, facts: import("../../host/catalog-view.js").EventFacts }[]} */
  const retained = [];
  let seq = 0;
  /** @type {Set<(event: Record<string, unknown>) => void>} */
  const listeners = new Set();

  /** The message `view` is sent for `entry`, or null when it sees none of it. */
  const eventMessage = (entry, view) => {
    const event = filterCatalogEvent(entry.event, entry.facts, view);
    return event
      ? {
          channel: CATALOG_CHANNEL,
          type: "event",
          epoch,
          seq: entry.seq,
          event,
        }
      : null;
  };

  return {
    /** The index events are filtered with; the host loads it once. */
    index,

    /**
     * Records a change and tells every client that sees it. Its kind must
     * be one the Protocol lists (@dream/protocol/catalog-events.js), whose
     * type it has (types/catalog-events.ts).
     * @param {{ kind: string } & Record<string, unknown>} event
     */
    publish(event) {
      if (!isCatalogEventKind(event.kind))
        throw new Error(
          `"${event.kind}" is not a catalog event kind of the Protocol.`,
        );
      seq += 1;
      const entry = { event, facts: index.factsOf(event), seq };
      index.observe(event);
      retained.push(entry);
      if (retained.length > retain) retained.shift();
      broadcast((view) => eventMessage(entry, view));
      for (const listener of listeners) {
        try {
          listener(event);
        } catch (error) {
          console.warn("[catalog] An event listener failed.", error);
        }
      }
    },

    /**
     * Tells `listener` of every event as it is published, unfiltered: for
     * the host's own work that waits on one (a run read that waits).
     * Returns the unsubscribe.
     * @param {(event: Record<string, unknown>) => void} listener
     */
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** Where the log is now. */
    getCursor: () => ({ epoch, seq }),

    /**
     * Sends a reconnecting client the events after its cursor, or `reset`.
     * @param {(message: object) => void} send to that client only
     * @param {unknown} cursor the channel's resume cursor
     * @param {unknown} [client] the client, whose view filters what it is sent
     */
    resume(send, cursor, client) {
      const oldest = retained[0]?.seq ?? seq + 1;
      const usable =
        cursor &&
        typeof cursor === "object" &&
        cursor.epoch === epoch &&
        Number.isInteger(cursor.seq) &&
        cursor.seq <= seq &&
        cursor.seq >= oldest - 1;
      if (!usable) {
        send({ channel: CATALOG_CHANNEL, type: "reset", epoch, seq });
        return;
      }
      const view = viewOf(client);
      for (const entry of retained) {
        if (entry.seq <= cursor.seq) continue;
        const message = eventMessage(entry, view);
        if (message) send(message);
      }
    },

    /** Clients send nothing on this channel. */
    receive() {},
  };
}
