import assert from "node:assert/strict";
import { test } from "vitest";
import type { BotRecord } from "@/types/ide";
import type { IdeState } from "../store/ide-store-types";
import { type BotApi, createBotActions } from "./bot-actions";
import { createBotCatalog } from "./bot-catalog";

const bot: BotRecord = {
  avatar: {},
  createdAt: "2026-12-02T00:00:00.000Z",
  homeChatId: "chat-1",
  id: "bot-1",
  mcpServers: [],
  model: "gpt-5",
  modelSpeed: "standard",
  name: "Ann",
  permissionLimit: "auto-accept-edits",
  projectId: "project-1",
  provider: "openai",
  reasoningEffort: null,
  updatedAt: "2026-12-02T00:00:00.000Z",
};

const fields = {
  instructions: "Be brief.",
  model: "gpt-5",
  modelSpeed: "standard" as const,
  name: "Ann",
  permissionLimit: "auto-accept-edits" as const,
  provider: "openai" as const,
  reasoningEffort: null,
};

const setup = ({ refreshFails = false } = {}) => {
  const calls: string[] = [];
  const catalog = createBotCatalog();
  const actions = createBotActions({
    api: {
      botInstructions: async ({ id }, options) => {
        calls.push(`instructions ${id} on ${options?.hostId}`);
        return { instructions: "Be brief." };
      },
      createBot: async (input, options) => {
        calls.push(`create ${input.name} on ${options?.hostId}`);
        return { bot };
      },
      removeBot: async ({ id }, options) => {
        calls.push(`remove ${id} on ${options?.hostId}`);
        return { removed: true };
      },
      updateBot: async (input, options) => {
        calls.push(`update ${input.id} on ${options?.hostId}`);
        return {
          bot: { ...bot, ...input, updatedAt: "2026-12-02T01:00:00.000Z" },
        };
      },
    } as BotApi,
    catalog,
    store: () => ({
      closeProject: (projectId) => {
        calls.push(`close ${projectId}`);
      },
      projects: [{ id: "project-1" }] as IdeState["projects"],
      refreshHostCatalog: async (hostId) => {
        calls.push(`refresh ${hostId}`);
        if (refreshFails) throw new Error("away");
      },
      showBot: async (projectId) => {
        calls.push(`show ${projectId}`);
        return true;
      },
    }),
  });
  return { actions, calls, catalog };
};

test("creating a Bot applies the Host's answer here, reloads its catalog and shows it", async () => {
  const { actions, calls, catalog } = setup();
  const created = await actions.create("devbox", fields);
  assert.equal(created.bot.id, "bot-1");
  assert.equal(created.shown, true);
  assert.deepEqual(calls, [
    "create Ann on devbox",
    "refresh devbox",
    "show project-1",
  ]);
  assert.equal(catalog.byProject("project-1")?.hostId, "devbox");
});

test("changing and removing a Bot apply here even when the reload fails", async () => {
  const { actions, calls, catalog } = setup({ refreshFails: true });
  await actions.create("local", fields);
  await actions.update("local", "bot-1", { name: "Bea" });
  assert.equal(catalog.byProject("project-1")?.name, "Bea");

  await actions.remove("local", bot);
  assert.equal(catalog.byProject("project-1"), null);
  // Its open Project closes here even though the reload failed.
  assert.deepEqual(calls.slice(-5), [
    "update bot-1 on local",
    "refresh local",
    "remove bot-1 on local",
    "close project-1",
    "refresh local",
  ]);
  assert.equal(await actions.instructions("local", "bot-1"), "Be brief.");
});
