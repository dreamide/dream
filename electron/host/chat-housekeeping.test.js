// The chat work the Host finishes itself: a title only for an untitled
// chat's first message, the time a turn ended, and removed chats'
// checkpoints (a removed folder's all at once).
import { expect, test } from "vitest";
import { createChatHousekeeping } from "./chat-housekeeping.js";

const until = async (check) => {
  for (let attempt = 0; attempt < 100 && !check(); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
};

const fakeCatalog = ({ title = "New chat", prompts = 0 } = {}) => {
  const writes = [];
  return {
    catalog: {
      chatPromptCount: async (_chatId, { except }) =>
        except === request.message.id ? prompts : prompts + 1,
      getChat: async (chatId) => ({
        deletedAt: null,
        id: chatId,
        model: "chat-model",
        provider: "openai",
        title,
      }),
      housekeepChat: async (operation) => {
        writes.push(operation);
        return null;
      },
      resolveProjectPath: async () => "/projects/a",
    },
    writes,
  };
};

const request = {
  message: {
    id: "message-1",
    parts: [{ text: "Fix the login bug", type: "text" }],
  },
  model: "run-model",
  provider: "anthropic",
};

test("an untitled chat's first message titles it, with the run's model", async () => {
  const { catalog, writes } = fakeCatalog();
  const asked = [];
  const housekeeping = createChatHousekeeping({
    catalog,
    checkReady: async () => null,
    generateTitle: async (options) => {
      asked.push(options);
      return "Login bug";
    },
  });
  housekeeping.submitted("c1", request);
  await until(() => writes.length === 1);
  expect(asked).toEqual([
    {
      fallbackModel: "run-model",
      projectPath: "/projects/a",
      promptText: "Fix the login bug",
      provider: "anthropic",
    },
  ]);
  expect(writes).toEqual([{ chatId: "c1", title: "Login bug", type: "title" }]);
});

test("a titled chat, or one with messages already, is left as it is", async () => {
  for (const options of [{ title: "Mine" }, { prompts: 2 }]) {
    const { catalog, writes } = fakeCatalog(options);
    let asked = 0;
    const housekeeping = createChatHousekeeping({
      catalog,
      checkReady: async () => null,
      generateTitle: async () => {
        asked += 1;
        return "Other";
      },
    });
    housekeeping.submitted("c1", request);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(asked).toBe(0);
    expect(writes).toEqual([]);
  }
});

test("a turn's end dates its chat, and removed chats lose their checkpoints", async () => {
  const { catalog, writes } = fakeCatalog();
  const deleted = [];
  const forgotten = [];
  const housekeeping = createChatHousekeeping({
    catalog,
    deleteCheckpoints: async (chat) => {
      deleted.push(chat);
      return 0;
    },
    forgetDirectory: async (folder) => {
      forgotten.push(folder);
    },
  });
  housekeeping.turnEnded("c1");
  await until(() => writes.length === 1);
  expect(writes[0]).toMatchObject({ chatId: "c1", type: "touch" });

  // A chat in a folder that stays loses its own checkpoints; a folder
  // removed with its chats loses all of its, once.
  await housekeeping.chatsRemoved(
    [
      { chatId: "c2", projectPath: "/projects/b" },
      { chatId: "c3", projectPath: "/chats/gone" },
      { chatId: "c4", projectPath: "/chats/gone" },
    ],
    Promise.resolve(["/chats/gone"]),
  );
  expect(deleted).toEqual([{ chatId: "c2", projectPath: "/projects/b" }]);
  expect(forgotten).toEqual(["/chats/gone"]);
});
