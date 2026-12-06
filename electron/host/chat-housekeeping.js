// The chat work the Host finishes itself, for every client alike, so none
// has to: a new chat's title, written from its first message; the time a
// chat's last turn ended; and a removed chat's checkpoints, dropped.
//
// A title is generated once a chat's first message is submitted (the turn
// runs meanwhile) and written only while the chat still has none
// (hub-store.js), so a title someone typed first stays; a client writing
// the chat back untitled does not erase it (catalog-store.js). It is written with
// the run's Provider and model: a Provider's own title model when it has
// one (`titleModel`), else a heuristic (api/chat/title.js).

import { normalizeProjectPathKey } from "@dream/protocol/catalog-entries.js";
import { generateChatTitle } from "../api/chat/title.js";
import { deleteChatCheckpoints } from "../api/checkpoints/service.js";
import { forgetProjectDirectory } from "../api/project-resources.js";
import { getProvider } from "../api/providers/registry.js";
import { UNTITLED_CHAT } from "./hub-store.js";

/** The text a run's message carries, for a title. */
const promptTextOf = (request) => {
  const parts = Array.isArray(request?.message?.parts)
    ? request.message.parts
    : [];
  const text = parts
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
  if (text) return text;
  // A message of Project references alone is titled by them.
  const references = Array.isArray(request?.projectReferences)
    ? request.projectReferences
    : [];
  return references
    .map((reference) => `- ${reference?.kind}: ${reference?.path}`)
    .join("\n");
};

/**
 * @param {{
 *   catalog: {
 *     getChat: (chatId: string) => Promise<any>,
 *     chatPromptCount: (chatId: string, options: { except: string | null }) => Promise<number>,
 *     resolveProjectPath: (ids: { chatId?: string | null }) => Promise<string | null>,
 *     housekeepChat: (operation: any) => Promise<unknown>,
 *   },
 *   generateTitle?: typeof generateChatTitle,
 *   checkReady?: (provider: string) => Promise<unknown>,
 *   deleteCheckpoints?: typeof deleteChatCheckpoints,
 *   forgetDirectory?: typeof forgetProjectDirectory,
 * }} options
 *   `generateTitle`, `checkReady`, `deleteCheckpoints`, `forgetDirectory`:
 *   the real ones by default; tests replace them.
 */
export function createChatHousekeeping({
  catalog,
  generateTitle = generateChatTitle,
  checkReady = (provider) => getProvider(provider).checkReady(),
  deleteCheckpoints = deleteChatCheckpoints,
  forgetDirectory = forgetProjectDirectory,
}) {
  /** Chats whose title is being written now. */
  const titling = new Set();

  /**
   * Titles `chatId` from `request` (a run just submitted, settled) when it
   * is the chat's first message and the chat has no title yet.
   */
  const titleChat = async (chatId, request) => {
    if (titling.has(chatId)) return;
    titling.add(chatId);
    try {
      const chat = await catalog.getChat(chatId);
      if (!chat || chat.deletedAt || chat.title !== UNTITLED_CHAT) return;
      // A chat a user had already written in (a branch, or one an older
      // client left untitled) keeps its name. This submission and its reply
      // may be saved already: its turn may have started.
      const earlier = await catalog.chatPromptCount(chatId, {
        except: request?.message?.id ?? null,
      });
      if (earlier > 0) return;
      const promptText = promptTextOf(request);
      if (!promptText) return;
      const provider = request.provider ?? chat.provider;
      if (await checkReady(provider)) return;
      const projectPath = await catalog.resolveProjectPath({ chatId });
      if (!projectPath) return;
      const title = await generateTitle({
        fallbackModel: request.model ?? chat.model,
        projectPath,
        promptText,
        provider,
      });
      if (title?.trim()) {
        await catalog.housekeepChat({ chatId, title, type: "title" });
      }
    } finally {
      titling.delete(chatId);
    }
  };

  return {
    /**
     * A run was submitted to `chatId`; `request` is it as queued.
     * @param {string} chatId
     * @param {any} request
     */
    submitted(chatId, request) {
      void titleChat(chatId, request).catch((error) => {
        console.warn(`[host] Unable to title chat ${chatId}.`, error);
      });
    },

    /**
     * A turn in `chatId` ended: the chat was last active now.
     * @param {string} chatId
     */
    turnEnded(chatId) {
      void catalog
        .housekeepChat({ at: new Date().toISOString(), chatId, type: "touch" })
        .catch((error) => {
          console.warn(`[host] Unable to update chat ${chatId}.`, error);
        });
    },

    /**
     * Chats were removed: their checkpoints go too. A folder removed with
     * them (`removedFolders`, once its removal has run) loses every
     * checkpoint kept for it; a chat's in a folder that stays, its own.
     * Best effort: a checkpoint left behind is harmless.
     * @param {{ chatId: string, projectPath: string }[]} chats
     * @param {Promise<string[]>} [removedFolders]
     */
    async chatsRemoved(chats, removedFolders = Promise.resolve([])) {
      if (chats.length === 0) return;
      const gone = new Set(
        (await removedFolders.catch(() => [])).map(normalizeProjectPathKey),
      );
      const forgotten = new Set();
      await Promise.all(
        chats.map(({ chatId, projectPath }) => {
          const key = normalizeProjectPathKey(projectPath);
          if (!gone.has(key)) {
            return deleteCheckpoints({ chatId, projectPath }).catch(() => {});
          }
          if (forgotten.has(key)) return null;
          forgotten.add(key);
          return forgetDirectory(projectPath).catch(() => {});
        }),
      );
    },
  };
}
