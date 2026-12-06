// The host catalog as a service: what clients read and change over the
// catalog routes, and what tells every client about each change.
//
// Reads go through the state reader (a pool of reader threads), writes
// through the state writer (the save queue and its worker thread), in
// order, so a chat row always lands before its transcript. The host's
// thread runs neither: a search or a large transcript never blocks it.
// Each applied change is published on the host socket's catalog channel,
// stamped with the `origin` client that made it so that client can skip
// its own echo.

import {
  projectFromRow,
  projectToCatalogRow,
} from "@dream/protocol/catalog-entries.js";
import { getPersistedStateDatabase } from "../persisted-state.js";
import { catalogReads } from "./catalog-store.js";
import { filterCatalogListing } from "./catalog-view.js";

/**
 * Reads on this thread's own connection: for a catalog given no reader
 * (route tests), never for a host serving clients.
 */
const inThreadReader = {
  read: async (type, payload = {}) =>
    catalogReads[type](getPersistedStateDatabase(), payload),
};

/** A project as the catalog shares it: no workspace fields. */
const catalogProject = (project) =>
  projectFromRow(projectToCatalogRow(project), {
    lastUsedAt: null,
    ui: undefined,
  });

/**
 * @param {{
 *   events: { publish: (event: object) => void, subscribe?: (listener: (event: Record<string, unknown>) => void) => () => void, index?: ReturnType<typeof import("./catalog-view.js").createCatalogIndex> },
 *   getWriter: () => import("../storage/save-queue.js").StateWriter,
 *   getReader?: () => { read: (type: string, payload?: object) => Promise<any> },
 *   getRunningChatIds?: () => string[],
 *   getBusyChatIds?: () => string[],
 *   getAwaitingApprovalChatIds?: () => string[],
 *   onChatsRemoved?: (removed?: { chatCheckpoints?: { chatId: string, projectPath: string }[], chatFolders?: string[], kindFolders?: { id: string, kind: string, path: string }[] }) => void,
 * }} options
 *   `getReader`: where reads run (storage/read-pool.js); this thread when
 *   omitted. `getRunningChatIds`: the chats with a turn running now,
 *   listed with the catalog so a client knows which to resume.
 *   `getBusyChatIds`: the chats with a turn at all, starting ones included,
 *   which a Bot's old runs are never removed from.
 *   `getAwaitingApprovalChatIds`: the chats whose turn waits on a tool
 *   approval now, listed so a client shows them before any event.
 *   `onChatsRemoved`: after a change removes chats or projects, with the
 *   folders of the standalone chat Projects a client's change removed,
 *   those of the Projects of a client's kind (`kindFolders`) and each
 *   removed chat with its Project's folder (`chatCheckpoints`).
 */
export function createHostCatalog({
  events,
  getWriter,
  getReader = () => inThreadReader,
  getRunningChatIds = () => [],
  getBusyChatIds = getRunningChatIds,
  getAwaitingApprovalChatIds = () => [],
  onChatsRemoved = () => {},
}) {
  const read = (type, payload) => getReader().read(type, payload);

  return {
    runQueue: (chatId) => read("run-queue", { chatId }),
    hasDispatchableRun: (chatId) => read("dispatchable-run", { chatId }),
    delegatedChatIds: (chatId) => read("delegated-chat-ids", { chatId }),
    delegatedTasks: (chatId) => read("delegated-tasks", { chatId }),
    transcriptPage: (request) => read("transcript-page", request),
    transcriptPageJson: (request) => read("transcript-page-json", request),
    providerSession: (chatId, provider) =>
      read("provider-session", { chatId, provider }),
    saveProviderSession: (payload) =>
      getWriter().write("provider-session", payload),
    async mutateRunQueue(operation) {
      const {
        chatIds,
        notifiedBotIds = [],
        result,
      } = await getWriter().write("run-queue", operation);
      if (operation.type === "delegate" && result && !result.duplicate) {
        const chat = await read("chat", { chatId: result.childChatId });
        events.publish({
          kind: "changes",
          chats: [chat],
          projects: [],
          removedChatIds: [],
          removedProjectIds: [],
          origin: "host",
        });
      }
      if (chatIds.length) {
        events.publish({
          kind: "queue",
          chatId: operation.chatId,
          chatIds,
          origin: "host",
        });
      }
      for (const botId of notifiedBotIds)
        events.publish({ botId, kind: "botNotifications", origin: "host" });
      return result;
    },
    /** Every Bot on this host. */
    listBots: () => read("bots"),
    /** One Bot by its id, its Project's or one of its chats', or null. */
    getBot: (id) => read("bot", { id }),
    /** A Bot with its MCP servers' credentials, for the host's own turns. */
    getBotWithSecrets: (id) => read("bot", { id, secrets: true }),
    botChatIds: (id) => read("bot-chat-ids", { id }),
    getBotByProject: (projectId) => read("bot-by-project", { projectId }),
    getBotByChat: (chatId) => read("bot-by-chat", { chatId }),
    /**
     * Writes one Bot operation (host/bot-store.js) and tells every client:
     * the Bot itself as a `bots` event, and its Project and chats as the
     * catalog changes they are.
     * @param {{ type: "create" | "update" | "remove", [key: string]: any }} operation
     * @param {{ origin?: string | null }} [options]
     */
    async writeBot(operation, { origin = null } = {}) {
      const result = await getWriter().write("bots", operation);
      const { bot, changes, project } = result;
      if (!bot) return result;
      const removed = operation.type === "remove";
      const projects = project && !removed ? [catalogProject(project)] : [];
      const chats = changes?.chats ?? [];
      const removedProjectIds = changes?.removedProjectIds ?? [];
      if (projects.length > 0 || chats.length > 0 || removedProjectIds.length) {
        events.publish({
          chats,
          kind: "changes",
          origin,
          projects,
          removedChatIds: [],
          removedProjectIds,
        });
      }
      events.publish({
        bots: removed ? [] : [bot],
        kind: "bots",
        origin,
        removedBotIds: removed ? [bot.id] : [],
      });
      if (removedProjectIds.length > 0) onChatsRemoved();
      return result;
    },
    /** A Bot's schedules. */
    listBotSchedules: (botId) => read("bot-schedules", { botId }),
    getBotSchedule: (id) => read("bot-schedule", { id }),
    /** Enabled schedules due at `now` (an ISO time). */
    dueBotSchedules: (now) => read("due-bot-schedules", { now }),
    /** The earliest next time of any enabled schedule, or null. */
    nextBotScheduleTime: () => read("next-bot-schedule-time"),
    /** How many schedules will run, and the earliest next time. */
    botScheduleSummary: () => read("bot-schedule-summary"),
    /** Bot runs whose Chat run is queued and never started. */
    queuedBotRuns: () => read("queued-bot-runs"),
    /** A Bot's runs, newest first. */
    listBotRuns: (botId) => read("bot-runs", { botId }),
    listBotNotifications: (botId) => read("bot-notifications", { botId }),
    botNotificationSummary: () => read("bot-notification-summary"),
    /**
     * Writes one Bot notification operation
     * (host/bot-notification-store.js) and tells every client that the
     * Bot's notifications changed, as a `botNotifications` event.
     */
    async writeBotNotifications(operation, { origin = null } = {}) {
      const result = await getWriter().write("bot-notifications", operation);
      if (result.botId) {
        try {
          events.publish({
            botId: result.botId,
            kind: "botNotifications",
            origin,
          });
        } catch (error) {
          console.warn("[bots] Unable to announce a notification.", error);
        }
      }
      return result;
    },
    /**
     * Writes one Bot schedule operation (host/bot-schedule-store.js) and
     * tells every client: a run it started as the chat it made and its
     * queue, and the Bot's schedules as a `botSchedules` event naming the
     * Bot. The events come from the write's own answer, and a failure to
     * send them never hides a run that was started.
     * @param {{ type: string, [key: string]: any }} operation
     * @param {{ origin?: string | null }} [options]
     */
    async writeBotSchedule(operation, { origin = null } = {}) {
      const result = await getWriter().write("bot-schedules", operation);
      try {
        if (result.chat) {
          events.publish({
            chats: [result.chat],
            kind: "changes",
            origin: "host",
            projects: [],
            removedChatIds: [],
            removedProjectIds: [],
          });
          events.publish({
            chatId: result.chat.id,
            chatIds: [result.chat.id],
            kind: "queue",
            origin: "host",
          });
        }
        if (result.botId) {
          events.publish({ botId: result.botId, kind: "botSchedules", origin });
        }
      } catch (error) {
        console.warn("[bots] Unable to announce a schedule change.", error);
      }
      return result;
    },
    /**
     * Pins a Bot run, or removes a Bot's old runs and their run chats
     * (bot-schedule-store.js, writeBotRuns); a prune is told which chats
     * have a turn going.
     */
    async writeBotRuns(operation, { origin = null } = {}) {
      const result = await getWriter().write(
        "bot-runs",
        operation.type === "prune"
          ? { ...operation, busyChatIds: getBusyChatIds() }
          : operation,
      );
      try {
        if (result.removedChatIds?.length > 0) {
          events.publish({
            chats: [],
            kind: "changes",
            origin: "host",
            projects: [],
            removedChatIds: result.removedChatIds,
            removedProjectIds: [],
          });
          onChatsRemoved();
        }
        if (result.botId) {
          events.publish({ botId: result.botId, kind: "botSchedules", origin });
          // A removed run chat leaves its notifications with nothing to open.
          if (result.removedChatIds?.length > 0)
            events.publish({
              botId: result.botId,
              kind: "botNotifications",
              origin: "host",
            });
        }
      } catch (error) {
        console.warn("[bots] Unable to announce a run change.", error);
      }
      return result;
    },
    /**
     * Every project, chat and Bot, raw, and the chats with a turn running.
     * Read after the writes queued before it (a reloaded window's last
     * changes). With a `view`, only what that view shows
     * (catalog-view.js).
     * @param {{ view?: import("./catalog-view.js").CatalogView }} [options]
     */
    list: async ({ view } = {}) => {
      await getWriter().settled();
      const listing = {
        ...(await read("catalog")),
        runningChatIds: getRunningChatIds(),
        awaitingApprovalChatIds: getAwaitingApprovalChatIds(),
      };
      return view
        ? filterCatalogListing(listing, view, {
            ownerOf: (id) => events.index?.project(id)?.owner ?? null,
          })
        : listing;
    },

    /**
     * Fills the catalog channel's index (catalog-view.js) from the
     * database; once, before clients are served.
     */
    async loadIndex() {
      await getWriter().settled();
      events.index?.load(await read("catalog-index"));
    },

    listChatIds: async () => {
      await getWriter().settled();
      return {
        chatIds: await read("chat-ids"),
        runningChatIds: getRunningChatIds(),
      };
    },

    listProjectPaths: async () => {
      await getWriter().settled();
      return await read("project-paths");
    },

    /**
     * One chat, raw, or null.
     * @param {string} chatId
     */
    getChat: (chatId) => read("chat", { chatId }),
    getProject: (projectId) => read("project", { projectId }),

    /** One Chat run by its id, with its chat's Project, or null. */
    getRun: (runId) => read("run", { runId }),

    /** How many messages a chat's transcript holds. */
    chatPromptCount: (chatId, { except = null } = {}) =>
      read("chat-prompt-count", { chatId, except }),

    /**
     * Starts a run, with the Project and chat it creates when they are new,
     * in one write (hub-store.js), and tells every client: the new Project
     * and chat as a change `origin` made, the queue as the host's.
     * @param {Parameters<typeof import("./hub-store.js").startHubRun>[1]} payload
     * @param {{ origin?: string | null }} [options]
     */
    async startRun(payload, { origin = null } = {}) {
      const { chats, ownedProjectIds, projects, queue } =
        await getWriter().write("hub-run", payload);
      for (const id of ownedProjectIds ?? [])
        events.index?.own(id, payload.ownerTokenId);
      if (chats.length > 0 || projects.length > 0) {
        events.publish({
          chats,
          kind: "changes",
          origin,
          projects,
          removedChatIds: [],
          removedProjectIds: [],
        });
      }
      if (queue.chatIds.length > 0) {
        events.publish({
          chatId: payload.run.chatId,
          chatIds: queue.chatIds,
          kind: "queue",
          origin: "host",
        });
      }
      return queue.result;
    },

    /**
     * The chat work the Host finishes itself (hub-store.js): tells every
     * client of the chat it changed, and answers it, or null.
     * @param {Parameters<typeof import("./hub-store.js").writeChatHousekeeping>[1]} operation
     */
    async housekeepChat(operation) {
      const chat = await getWriter().write("chat-housekeeping", operation);
      if (chat) {
        events.publish({
          chats: [chat],
          kind: "changes",
          origin: "host",
          projects: [],
          removedChatIds: [],
          removedProjectIds: [],
        });
      }
      return chat;
    },

    /**
     * Tells `listener` of every catalog event as it is published; returns
     * the unsubscribe. None for a catalog whose events cannot be followed.
     * @param {(event: Record<string, unknown>) => void} listener
     */
    subscribe: (listener) => events.subscribe?.(listener) ?? (() => {}),

    /**
     * What the catalog index knows of a Project (catalog-view.js): its
     * kind, id and the App token that created it; undefined for one it
     * does not know.
     * @param {string} projectId
     */
    projectFacts: (projectId) => events.index?.project(projectId),

    /** The Host settings and MCP server definitions (host-settings-store.js). */
    hostSettings: () => read("host-settings"),

    /**
     * Writes Host settings (host-settings-store.js) and tells every client
     * they changed, as a `hostSettings` event that carries nothing else:
     * each reads them again with what its access allows.
     * @param {{ settings?: unknown, mcpServers?: any[], importOnce?: boolean }} change
     * @param {{ origin?: string | null }} [options]
     */
    async writeHostSettings(change, { origin = null } = {}) {
      const result = await getWriter().write("host-settings", change);
      if (result.written) events.publish({ kind: "hostSettings", origin });
      return result;
    },

    /**
     * The directory of a chat's project (or a project's), or null.
     * @param {{ chatId?: string | null, projectId?: string | null }} ids
     */
    resolveProjectPath: (ids) => read("project-path", ids),

    /**
     * Applies a change set and tells every client what was applied.
     * `ownerTokenId`: the App token making it, whose new Projects they are.
     * @param {import("./catalog-store.js").CatalogChanges} changes
     * @param {{ origin?: string | null, ownerTokenId?: string | null }} [options]
     */
    async applyChanges(changes, { origin = null, ownerTokenId = null } = {}) {
      const {
        chats,
        projects,
        ownedProjectIds = [],
        removedChatCheckpoints = [],
        removedChatFolders = [],
        removedKindFolders = [],
        ...result
      } = await getWriter().write(
        "catalog-changes",
        ownerTokenId ? { ...changes, ownerTokenId } : changes,
      );
      // Known as the token's before the event about them is filtered.
      for (const id of ownedProjectIds) events.index?.own(id, ownerTokenId);
      if (
        projects.length > 0 ||
        chats.length > 0 ||
        result.removedProjectIds.length > 0 ||
        result.removedChatIds.length > 0
      ) {
        events.publish({
          chats,
          kind: "changes",
          origin,
          projects,
          removedChatIds: result.removedChatIds,
          removedProjectIds: result.removedProjectIds,
        });
      }
      if (
        result.removedProjectIds.length > 0 ||
        result.removedChatIds.length > 0
      ) {
        onChatsRemoved({
          chatCheckpoints: removedChatCheckpoints,
          chatFolders: removedChatFolders,
          kindFolders: removedKindFolders,
        });
      }
      return result;
    },

    /**
     * A chat's transcript parsed in the read worker so the host thread does
     * not block on JSON.parse when preparing a turn.
     * @param {string} chatId
     * @returns {Promise<unknown[]>}
     */
    getTranscript: (chatId) => read("transcript", { chatId }),

    /**
     * A chat's transcript as the JSON text of its message array, to send
     * as is: it is never parsed or re-serialized on this thread.
     * @param {string} chatId
     * @returns {Promise<string>}
     */
    getTranscriptJson: (chatId) => read("transcript-json", { chatId }),

    /**
     * The chats whose transcript says `query`, newest first.
     * @param {string} query
     * @param {{ limit?: number }} [options]
     */
    search: (query, { limit } = {}) => read("search", { limit, query }),

    /**
     * Replaces a chat's transcript, from `fromIndex` on when given (the
     * messages before it stay as they are); false when the chat does not
     * exist.
     * @param {string} chatId
     * @param {unknown[]} messages
     * @param {{ fromIndex?: number, mergeOnly?: boolean, origin?: string | null }} [options]
     */
    async saveTranscript(
      chatId,
      messages,
      { fromIndex = 0, mergeOnly = false, origin = null } = {},
    ) {
      const saved =
        (await getWriter().write("transcript", {
          chatId,
          fromIndex,
          mergeOnly,
          messages,
        })) === true;
      if (saved) {
        events.publish({
          chatId,
          kind: "transcript",
          ...(mergeOnly ? {} : { messageCount: fromIndex + messages.length }),
          origin,
        });
      }
      return saved;
    },
  };
}
