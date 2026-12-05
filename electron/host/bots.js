// Bots as a host service (GLOSSARY.md, Bot): creating, changing and removing
// a Bot, which is a record, a Project of kind `bot` whose folder is its bot
// home, and a home chat. The catalog writes the rows and tells every
// client; this module owns the folder beside them.
import { randomUUID } from "node:crypto";
import {
  forgetProjectDirectory,
  releaseProjectDirectory,
} from "../api/project-resources.js";
import { normalizeModelSpeed } from "../shared/model-selection.js";
import {
  createBotHome,
  ensureBotSoulFile,
  instructionsFromAgentsFile,
  readBotInstructions,
  removeBotHome,
  writeBotInstructions,
} from "./bot-homes.js";
import {
  BOT_PERMISSION_LIMITS,
  capBotPermission,
  DEFAULT_BOT_PERMISSION_LIMIT,
} from "./bot-permissions.js";
import { getChatFolderOwner } from "./chat-folders.js";

export {
  BOT_PERMISSION_LIMITS,
  capBotPermission,
  DEFAULT_BOT_PERMISSION_LIMIT,
};

/** How long a removal waits for its Bot's stopped turns to settle. */
const STOP_SETTLE_MS = 15_000;

/** Thrown for a Bot that does not exist; routes answer 404. */
export class BotNotFoundError extends Error {
  constructor() {
    super("Bot not found.");
    this.name = "BotNotFoundError";
  }
}

/** This host's owner tag, or null when no host is configured. */
const defaultOwner = async () => {
  try {
    const { resolveStateDatabasePath } = await import("../persisted-state.js");
    return getChatFolderOwner(resolveStateDatabasePath());
  } catch {
    return null;
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {{
 *   catalog: ReturnType<typeof import("./catalog.js").createHostCatalog>,
 *   turns?: { isRunning: (chatId: string) => boolean,
 *     stop: (chatId: string) => boolean } | null,
 *   homeOptions?: { home?: string, owner?: string | null,
 *     findGitTopLevel?: (folder: string) => Promise<string | null> },
 *   projectDirectory?: { release: () => Promise<void>,
 *     forget: (folder: string) => Promise<void> },
 *   now?: () => Date,
 *   createId?: () => string,
 * }} options
 *   `homeOptions`: where bot homes go and whose they are (tests).
 *   `projectDirectory`: what Dream holds for a folder outside it (agent
 *   processes, checkpoint snapshots), released when a Bot goes.
 */
export function createBotService({
  catalog,
  turns = null,
  homeOptions = {},
  projectDirectory = {
    forget: forgetProjectDirectory,
    release: releaseProjectDirectory,
  },
  now = () => new Date(),
  createId = randomUUID,
}) {
  let owner;
  const homeOwner = async () =>
    (owner ??= homeOptions.owner ?? (await defaultOwner()));
  const homeOf = async (bot) => ({
    ...homeOptions,
    botId: bot.id,
    owner: await homeOwner(),
  });

  // One change to a Bot at a time, so a rename and an instructions edit
  // cannot interleave their file and row writes.
  const queues = new Map();
  const serialize = (id, task) => {
    const previous = queues.get(id) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.then(
      () => {},
      () => {},
    );
    queues.set(id, settled);
    void settled.then(() => {
      if (queues.get(id) === settled) queues.delete(id);
    });
    return next;
  };

  const requireBot = async (id) => {
    const bot = await catalog.getBot(id);
    if (!bot) throw new BotNotFoundError();
    return bot;
  };
  const folderOf = async (bot) => {
    const folder = await catalog.resolveProjectPath({
      projectId: bot.projectId,
    });
    if (!folder) throw new Error("The bot's home is missing.");
    return folder;
  };

  const waitForStop = async (chatIds) => {
    const deadline = Date.now() + STOP_SETTLE_MS;
    while (
      turns &&
      chatIds.some((chatId) => turns.isRunning(chatId)) &&
      Date.now() < deadline
    ) {
      await sleep(50);
    }
  };

  const ensuredSouls = new Set();
  const ensureSoul = async (bot) => {
    if (ensuredSouls.has(bot.id)) return;
    try {
      const folder = await catalog.resolveProjectPath({
        projectId: bot.projectId,
      });
      if (!folder) return;
      await ensureBotSoulFile(folder, await homeOf(bot));
      ensuredSouls.add(bot.id);
    } catch {
      // Missing or unavailable homes are left alone.
    }
  };

  const ensureSoulFiles = async () => {
    const list = await catalog.listBots();
    await Promise.all(list.map(ensureSoul));
    return list;
  };

  return {
    ensureSoulFiles,
    list: ensureSoulFiles,

    /**
     * Creates a Bot: its home (with its instructions), then its Project,
     * home chat and record in one write. A failed write removes the home.
     * @param {{ name: string, provider: string, model: string,
     *   modelSpeed?: string, reasoningEffort?: string | null,
     *   permissionLimit?: string, instructions?: string, avatar?: object,
     *   mcpServers?: object[] }} input
     * @param {{ origin?: string | null }} [options]
     */
    async create(input, { origin = null } = {}) {
      const botId = createId();
      const projectId = createId();
      const chatId = createId();
      const name = input.name.trim();
      const modelSpeed = normalizeModelSpeed(input.modelSpeed);
      const permissionLimit =
        input.permissionLimit ?? DEFAULT_BOT_PERMISSION_LIMIT;
      const home = await createBotHome({
        ...homeOptions,
        botId,
        instructions: input.instructions ?? "",
        name,
        owner: await homeOwner(),
      });
      const createdAt = now().toISOString();
      try {
        const { bot } = await catalog.writeBot(
          {
            type: "create",
            bot: {
              avatar: input.avatar ?? {},
              id: botId,
              mcpServers: input.mcpServers ?? [],
              model: input.model,
              modelSpeed,
              name,
              permissionLimit,
              provider: input.provider,
              reasoningEffort: input.reasoningEffort ?? null,
            },
            chat: {
              createdAt,
              id: chatId,
              model: input.model,
              modelSpeed,
              permissionMode: permissionLimit,
              projectId,
              provider: input.provider,
              reasoningEffort: input.reasoningEffort ?? null,
              title: name,
              updatedAt: createdAt,
            },
            project: {
              browserUrl: "",
              id: projectId,
              model: input.model,
              modelSpeed,
              name,
              path: home.path,
              provider: input.provider,
              reasoningEffort: input.reasoningEffort ?? null,
              runCommand: "",
              standalone: { botId, createdAt, kind: "bot" },
            },
          },
          { origin },
        );
        return bot;
      } catch (error) {
        await removeBotHome(home.path, await homeOf({ id: botId })).catch(
          () => {},
        );
        throw error;
      }
    },

    /** A Bot's instructions, as its `AGENTS.md` holds them. */
    async instructions({ id }) {
      const bot = await requireBot(id);
      return {
        instructions: instructionsFromAgentsFile(
          await readBotInstructions(await folderOf(bot)),
        ),
      };
    },

    /**
     * Changes a Bot. Its row is written first; then `instructions`, when
     * given, replaces its `AGENTS.md`, and a new name retitles that file.
     * @param {{ id: string, instructions?: string, [field: string]: any }} input
     * @param {{ origin?: string | null }} [options]
     */
    update: ({ id, instructions, ...fields }, { origin = null } = {}) =>
      serialize(id, async () => {
        const before = await requireBot(id);
        if (typeof fields.name === "string") fields.name = fields.name.trim();
        const result = await catalog.writeBot(
          { type: "update", id, fields },
          { origin },
        );
        if (!result.bot) throw new BotNotFoundError();
        const { bot } = result;
        if (instructions !== undefined || bot.name !== before.name) {
          const folder = await folderOf(bot);
          const text =
            instructions ??
            instructionsFromAgentsFile(await readBotInstructions(folder));
          await writeBotInstructions(folder, bot.name, text, await homeOf(bot));
        }
        return bot;
      }),

    /**
     * Removes a Bot, its chats and runs, and its home with its memory. The
     * write that removes its rows is the fence: no run can be queued or
     * claimed for its chats after it. Its live turns are then stopped and
     * waited for before the home and the snapshots kept for it go. A home
     * that cannot be removed now (a file held open) is swept later.
     * @param {{ id: string }} input
     * @param {{ origin?: string | null }} [options]
     */
    remove: ({ id }, { origin = null } = {}) =>
      serialize(id, async () => {
        const bot = await requireBot(id);
        const folder = await catalog.resolveProjectPath({
          projectId: bot.projectId,
        });
        const chatIds = await catalog.botChatIds(id);
        const result = await catalog.writeBot(
          { type: "remove", id },
          { origin },
        );
        if (!result.bot) throw new BotNotFoundError();
        for (const chatId of chatIds) turns?.stop(chatId);
        await waitForStop(chatIds);
        if (folder) {
          await projectDirectory.release();
          await projectDirectory.forget(folder);
          await removeBotHome(folder, await homeOf(bot)).catch((error) => {
            console.warn("Unable to remove a bot's home now.", error);
          });
        }
        return { removed: true };
      }),
  };
}
