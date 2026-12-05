/**
 * Creating, changing and removing Bots from this window (GLOSSARY.md, Bot).
 * The Host does not send a window its own events back, so each action
 * applies the Host's answer here: the Bot to the bot catalog, and the
 * Project and chats it wrote by reloading that Host's catalog.
 */
import { apiClient } from "@/lib/api-client";
import type {
  BotPermissionLimit,
  BotRecord,
  ModelSpeed,
  ReasoningEffort,
} from "@/types/ide";
import { useIdeStore } from "../ide-store";
import type { IdeState } from "../store/ide-store-types";
import { botCatalog } from "./bot-catalog";

export interface BotFields {
  name: string;
  provider: BotRecord["provider"];
  model: string;
  modelSpeed: ModelSpeed;
  reasoningEffort: ReasoningEffort | null;
  permissionLimit: BotPermissionLimit;
  instructions: string;
  avatar?: BotRecord["avatar"];
}

export type BotApi = Pick<
  typeof apiClient,
  "botInstructions" | "createBot" | "removeBot" | "updateBot"
>;

type BotStore = Pick<
  IdeState,
  "closeProject" | "projects" | "refreshHostCatalog" | "showBot"
>;

export const createBotActions = ({
  api = apiClient,
  catalog = botCatalog,
  store = () => useIdeStore.getState(),
}: {
  api?: BotApi;
  catalog?: Pick<typeof botCatalog, "apply">;
  store?: () => BotStore;
} = {}) => {
  /** The Host's catalog, reloaded for what a Bot write changed there. */
  const reload = async (hostId: string) => {
    try {
      await store().refreshHostCatalog(hostId);
    } catch (error) {
      console.warn(`Unable to refresh the catalog of host ${hostId}.`, error);
    }
  };

  return {
    /**
     * Creates a Bot on `hostId` and shows it; `shown` is false when it was
     * created but this window could not show it.
     */
    async create(
      hostId: string,
      fields: BotFields,
    ): Promise<{ bot: BotRecord; shown: boolean }> {
      const { bot } = await api.createBot(fields, { hostId });
      catalog.apply(hostId, { bots: [bot] });
      await reload(hostId);
      const shown = await store().showBot(bot.projectId);
      return { bot, shown };
    },

    /** Changes the fields given; `instructions` replaces its `AGENTS.md`. */
    async update(
      hostId: string,
      id: string,
      fields: Partial<BotFields>,
    ): Promise<BotRecord> {
      const { bot } = await api.updateBot({ ...fields, id }, { hostId });
      catalog.apply(hostId, { bots: [bot] });
      await reload(hostId);
      return bot;
    },

    /**
     * Removes a Bot with its chats and memory. Its Project closes here at
     * once, whether or not the reload that removes it gets through.
     */
    async remove(
      hostId: string,
      { id, projectId }: Pick<BotRecord, "id" | "projectId">,
    ): Promise<void> {
      await api.removeBot({ id }, { hostId });
      catalog.apply(hostId, { removedBotIds: [id] });
      if (store().projects.some((project) => project.id === projectId)) {
        store().closeProject(projectId);
      }
      await reload(hostId);
    },

    /** A Bot's instructions, as its `AGENTS.md` holds them. */
    async instructions(hostId: string, id: string): Promise<string> {
      const { instructions } = await api.botInstructions({ id }, { hostId });
      return instructions;
    },
  };
};

export const botActions = createBotActions();
