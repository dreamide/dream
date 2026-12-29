// The Host catalog: Projects, Chats, Transcripts, Provider sessions, Hub
// runs, and the authoritative in-memory CatalogIndex (`catalog-view.js`).
//
// Reads go through the state bus's read pool, writes through its save queue,
// and each applied change is published on the Host socket's catalog channel.
// Non-catalog domains (run queues, Host settings) sit beside this
// module on the same `bus` rather than inflating its interface.
import { filterCatalogListing } from "./catalog-view.js";
import { createRunQueueStore } from "./run-queue-store.js";
import { createHostStateBus } from "./state-bus.js";

/**
 * @param {{
 *   bus?: ReturnType<typeof createHostStateBus>,
 *   events?: { publish: (event: object) => void, subscribe?: (listener: (event: Record<string, unknown>) => void) => () => void, index?: ReturnType<typeof import("./catalog-view.js").createCatalogIndex> },
 *   getWriter?: () => import("../storage/save-queue.js").StateWriter,
 *   getReader?: () => { read: (type: string, payload?: object) => Promise<any> },
 *   index?: ReturnType<typeof import("./catalog-view.js").createCatalogIndex>,
 *   getRunningChatIds?: () => string[],
 *   getBusyChatIds?: () => string[],
 *   getAwaitingApprovalChatIds?: () => string[],
 *   onChatsRemoved?: (removed?: { chatCheckpoints?: { chatId: string, projectPath: string }[], managedFolders?: { id: string, kind: string, path: string }[] }) => void,
 * }} options
 */
export function createHostCatalog({
  bus: providedBus,
  events,
  getWriter,
  getReader,
  index: providedIndex,
  getRunningChatIds = () => [],
  getAwaitingApprovalChatIds = () => [],
  onChatsRemoved = () => {},
}) {
  const bus =
    providedBus ??
    createHostStateBus({
      events,
      getReader,
      getWriter,
      index: providedIndex,
    });
  const runs = createRunQueueStore(bus);

  return {
    /** Shared persistence + event bus for sibling domain modules. */
    bus,
    /** Authoritative in-memory CatalogIndex owned by the Host catalog. */
    index: bus.index,
    /** Domain persistence handle for Chat run queues and delegated tasks. */
    runs,

    /**
     * Every project and chat, raw, and the chats with a turn running.
     * Read after the writes queued before it. With a `view`, only what that
     * view shows (`catalog-view.js`).
     * @param {{ view?: import("./catalog-view.js").CatalogView }} [options]
     */
    list: async ({ view } = {}) => {
      await bus.settled();
      const listing = {
        ...(await bus.read("catalog")),
        awaitingApprovalChatIds: getAwaitingApprovalChatIds(),
        runningChatIds: getRunningChatIds(),
      };
      return view
        ? filterCatalogListing(listing, view, {
            ownerOf: (id) => bus.index.project(id)?.owner ?? null,
          })
        : listing;
    },

    /** Fills the Host's CatalogIndex from the database; once before serving. */
    async loadIndex() {
      await bus.settled();
      bus.index.load(await bus.read("catalog-index"));
    },

    /** What the CatalogIndex knows of a Project, or undefined. */
    projectFacts: (projectId) => bus.index.project(projectId),

    listChatIds: async () => {
      await bus.settled();
      return {
        chatIds: await bus.read("chat-ids"),
        runningChatIds: getRunningChatIds(),
      };
    },

    listProjectPaths: async () => {
      await bus.settled();
      return await bus.read("project-paths");
    },

    getChat: (chatId) => bus.read("chat", { chatId }),
    htmlDocument: (request) => bus.read("html-document", request),
    saveHtmlDocument: (document) => bus.write("html-document", document),
    discardPendingHtml: (chatId) =>
      bus.write("discard-pending-html", { chatId }),
    getProject: (projectId) => bus.read("project", { projectId }),
    runReply: (runId) => bus.read("run-reply", { runId }),
    getRun: (runId) => bus.read("run", { runId }),
    chatPromptCount: (chatId, { except = null } = {}) =>
      bus.read("chat-prompt-count", { chatId, except }),
    resolveProjectPath: (ids) => bus.read("project-path", ids),

    providerSession: (chatId, provider) =>
      bus.read("provider-session", { chatId, provider }),
    saveProviderSession: (payload) => bus.write("provider-session", payload),

    /**
     * Starts a run, with the Project and chat it creates when they are new,
     * in one write (`hub-store.js`), and publishes the change and queue events.
     * @param {Parameters<typeof import("./hub-store.js").startHubRun>[1]} payload
     * @param {{ origin?: string | null }} [options]
     */
    async startRun(payload, { origin = null } = {}) {
      const { chats, ownedProjectIds, projects, queue } = await bus.write(
        "hub-run",
        payload,
      );
      for (const id of ownedProjectIds ?? []) {
        bus.index.own(id, payload.ownerTokenId);
      }
      if (chats.length > 0 || projects.length > 0) {
        bus.publish({
          chats,
          kind: "changes",
          origin,
          projects,
          removedChatIds: [],
          removedProjectIds: [],
        });
      }
      if (queue.chatIds.length > 0) {
        bus.publish({
          chatId: payload.run.chatId,
          chatIds: queue.chatIds,
          kind: "queue",
          origin: "host",
        });
      }
      return queue.result;
    },

    /**
     * Chat housekeeping written by the Host (`hub-store.js`).
     * @param {Parameters<typeof import("./hub-store.js").writeChatHousekeeping>[1]} operation
     */
    async housekeepChat(operation) {
      const chat = await bus.write("chat-housekeeping", operation);
      if (chat) {
        bus.publish({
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

    /** Subscribes to every catalog event as it is published, unfiltered. */
    subscribe: (listener) => bus.subscribe(listener),

    /**
     * Applies a change set and tells every client what was applied.
     * @param {import("./catalog-store.js").CatalogChanges} changes
     * @param {{ origin?: string | null, ownerTokenId?: string | null }} [options]
     */
    async applyChanges(changes, { origin = null, ownerTokenId = null } = {}) {
      const {
        chats,
        projects,
        ownedProjectIds = [],
        removedChatCheckpoints = [],
        removedManagedFolders = [],
        ...result
      } = await bus.write(
        "catalog-changes",
        ownerTokenId ? { ...changes, ownerTokenId } : changes,
      );
      // Known as the token's before the event announcing them is filtered.
      for (const id of ownedProjectIds) bus.index.own(id, ownerTokenId);
      if (
        projects.length > 0 ||
        chats.length > 0 ||
        result.removedProjectIds.length > 0 ||
        result.removedChatIds.length > 0
      ) {
        bus.publish({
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
          managedFolders: removedManagedFolders,
        });
      }
      return result;
    },

    getTranscript: (chatId) => bus.read("transcript", { chatId }),
    getTranscriptJson: (chatId) => bus.read("transcript-json", { chatId }),
    transcriptPage: (request) => bus.read("transcript-page", request),
    transcriptPageJson: (request) => bus.read("transcript-page-json", request),
    search: (query, { limit } = {}) => bus.read("search", { limit, query }),

    async saveTranscript(
      chatId,
      messages,
      { fromIndex = 0, mergeOnly = false, origin = null, runId = null } = {},
    ) {
      const saved =
        (await bus.write("transcript", {
          chatId,
          fromIndex,
          mergeOnly,
          messages,
          runId,
        })) === true;
      if (saved) {
        bus.publish({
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
