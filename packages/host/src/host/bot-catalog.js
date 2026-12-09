// Bot persistence handle over the Host state bus: Bot records, schedules,
// runs, and notifications. Split out of `catalog.js` so the core Host catalog
// owns only Projects, Chats, Transcripts, and the CatalogIndex.
import {
  projectFromRow,
  projectToCatalogRow,
} from "@dream/protocol/catalog-entries.js";

/** A project as the catalog shares it: no workspace fields. */
const catalogProject = (project) =>
  projectFromRow(projectToCatalogRow(project), {
    lastUsedAt: null,
    ui: undefined,
  });

/**
 * @param {{
 *   bus: ReturnType<typeof import("./state-bus.js").createHostStateBus>,
 *   getBusyChatIds?: () => string[],
 *   onChatsRemoved?: (removed?: { chatCheckpoints?: { chatId: string, projectPath: string }[], managedFolders?: { id: string, kind: string, path: string }[] }) => void,
 * }} options
 */
export function createBotCatalog({
  bus,
  getBusyChatIds = () => [],
  onChatsRemoved = () => {},
}) {
  return {
    /** Every Bot on this host. */
    listBots: () => bus.read("bots"),
    /** One Bot by its id, its Project's or one of its chats', or null. */
    getBot: (id) => bus.read("bot", { id }),
    /** A Bot with its MCP servers' credentials, for the host's own turns. */
    getBotWithSecrets: (id) => bus.read("bot", { id, secrets: true }),
    botChatIds: (id) => bus.read("bot-chat-ids", { id }),
    getBotByProject: (projectId) => bus.read("bot-by-project", { projectId }),
    getBotByChat: (chatId) => bus.read("bot-by-chat", { chatId }),

    /**
     * Writes one Bot operation (host/bot-store.js) and tells every client:
     * the Bot itself as a `bots` event, and its Project and chats as the
     * catalog changes they are.
     * @param {{ type: "create" | "update" | "remove", [key: string]: any }} operation
     * @param {{ origin?: string | null }} [options]
     */
    async writeBot(operation, { origin = null } = {}) {
      const result = await bus.write("bots", operation);
      const { bot, changes, project } = result;
      if (!bot) return result;
      const removed = operation.type === "remove";
      const projects = project && !removed ? [catalogProject(project)] : [];
      const chats = changes?.chats ?? [];
      const removedProjectIds = changes?.removedProjectIds ?? [];
      if (projects.length > 0 || chats.length > 0 || removedProjectIds.length) {
        bus.publish({
          chats,
          kind: "changes",
          origin,
          projects,
          removedChatIds: [],
          removedProjectIds,
        });
      }
      bus.publish({
        bots: removed ? [] : [bot],
        kind: "bots",
        origin,
        removedBotIds: removed ? [bot.id] : [],
      });
      if (removedProjectIds.length > 0) {
        onChatsRemoved({ chatCheckpoints: [], managedFolders: [] });
      }
      return result;
    },

    /** A Bot's schedules. */
    listBotSchedules: (botId) => bus.read("bot-schedules", { botId }),
    getBotSchedule: (id) => bus.read("bot-schedule", { id }),
    /** Enabled schedules due at `now` (an ISO time). */
    dueBotSchedules: (now) => bus.read("due-bot-schedules", { now }),
    /** The earliest next time of any enabled schedule, or null. */
    nextBotScheduleTime: () => bus.read("next-bot-schedule-time"),
    /** How many schedules will run, and the earliest next time. */
    botScheduleSummary: () => bus.read("bot-schedule-summary"),
    /** Bot runs whose Chat run is queued and never started. */
    queuedBotRuns: () => bus.read("queued-bot-runs"),
    /** A Bot's runs, newest first. */
    listBotRuns: (botId) => bus.read("bot-runs", { botId }),
    listBotNotifications: (botId) => bus.read("bot-notifications", { botId }),
    botNotificationSummary: () => bus.read("bot-notification-summary"),

    /**
     * Writes one Bot notification operation (host/bot-notification-store.js)
     * and announces `botNotifications`.
     */
    async writeBotNotifications(operation, { origin = null } = {}) {
      const result = await bus.write("bot-notifications", operation);
      if (result.botId) {
        try {
          bus.publish({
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
     * announces any started run chat, queue update, and schedule change.
     * @param {{ type: string, [key: string]: any }} operation
     * @param {{ origin?: string | null }} [options]
     */
    async writeBotSchedule(operation, { origin = null } = {}) {
      const result = await bus.write("bot-schedules", operation);
      try {
        if (result.chat) {
          bus.publish({
            chats: [result.chat],
            kind: "changes",
            origin: "host",
            projects: [],
            removedChatIds: [],
            removedProjectIds: [],
          });
          bus.publish({
            chatId: result.chat.id,
            chatIds: [result.chat.id],
            kind: "queue",
            origin: "host",
          });
        }
        if (result.botId) {
          bus.publish({ botId: result.botId, kind: "botSchedules", origin });
        }
      } catch (error) {
        console.warn("[bots] Unable to announce a schedule change.", error);
      }
      return result;
    },

    /**
     * Pins a Bot run or prunes old runs and their run chats; a prune is told
     * which chats have a turn going.
     */
    async writeBotRuns(operation, { origin = null } = {}) {
      const result = await bus.write(
        "bot-runs",
        operation.type === "prune"
          ? { ...operation, busyChatIds: getBusyChatIds() }
          : operation,
      );
      try {
        if (result.removedChatIds?.length > 0) {
          bus.publish({
            chats: [],
            kind: "changes",
            origin: "host",
            projects: [],
            removedChatIds: result.removedChatIds,
            removedProjectIds: [],
          });
          onChatsRemoved({ chatCheckpoints: [], managedFolders: [] });
        }
        if (result.botId) {
          bus.publish({ botId: result.botId, kind: "botSchedules", origin });
          if (result.removedChatIds?.length > 0) {
            bus.publish({
              botId: result.botId,
              kind: "botNotifications",
              origin: "host",
            });
          }
        }
      } catch (error) {
        console.warn("[bots] Unable to announce a run change.", error);
      }
      return result;
    },
  };
}
