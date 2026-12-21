// Host settings end to end: a run submitted with only a chat and a message
// takes the Host's defaults and MCP servers, whose secret values reach the
// run and never the state database; a client without `manage` reads no
// secret value; the desktop's import happens once.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";

const seen = vi.hoisted(() => ({ runs: [] }));

vi.mock("./providers/registry.js", async () => {
  const { streamAgentTurn } = await import("./chat/agent-turn.js");
  return {
    getProvider: (id) => ({
      id,
      modelSwitchInSession: true,
      browserTools: "none",
      checkReady: async () => null,
      stream: ({
        abortSignal,
        mcpServers,
        messages,
        model,
        modelSpeed,
        permissionMode,
        projectPath,
        responseMessageMetadata,
      }) => {
        seen.runs.push({
          mcpServers,
          model,
          modelSpeed,
          permissionMode,
          projectPath,
          provider: id,
        });
        return streamAgentTurn({
          abortSignal,
          execute: async (turn) => {
            turn.text("done", "t");
            turn.endText("t");
          },
          label: "Test",
          messages,
          model,
          projectPath,
          provider: id,
          responseMessageMetadata,
        });
      },
    }),
  };
});

const { createHostCatalog } = await import("../host/catalog.js");
const { createHostSecrets } = await import("../host/host-secrets.js");
const { createHostSettings } = await import("../host/host-settings.js");
const {
  createCatalogReadPool: createStateReadPool,
  createCatalogSaveQueue: createStateSaveQueue,
} = await import("../host/catalog-storage.js");
const { createRunConfig } = await import("./chat/run-config.js");
const { createRunScheduler } = await import("./chat/run-scheduler.js");
const { createTurnRegistry } = await import("./chat/turn-registry.js");
const { executeChatRequest } = await import("./chat-routes.js");
const { registerHostSettingsRoutes } = await import(
  "./host-settings-routes.js"
);

const cleanups = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  seen.runs = [];
});

const SECRET = "secret-value-7d1f";

const docsServer = {
  args: [],
  command: "docs-mcp",
  enabled: true,
  env: { DOCS_TOKEN: SECRET },
  headers: { Authorization: SECRET },
  id: "docs",
  name: "docs",
  transport: "stdio",
  url: "",
};

const until = async (read, predicate) => {
  for (let attempt = 0; attempt < 300; attempt++) {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("Queue did not settle.");
};

const setup = async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "dream-host-set-"));
  cleanups.push(() =>
    rm(directory, { force: true, maxRetries: 5, recursive: true }),
  );
  const databasePath = path.join(directory, "state.db");
  const writer = createStateSaveQueue({ databasePath });
  cleanups.push(() => writer.flushAndClose());
  const reader = createStateReadPool({ databasePath, whenReady: writer.ready });
  cleanups.push(() => reader.close());
  const events = [];
  const catalog = createHostCatalog({
    events: { publish: (event) => events.push(event) },
    getReader: () => reader,
    getWriter: () => writer,
  });
  const secretsFile = path.join(directory, "host-secrets.json");
  const createSettings = () =>
    createHostSettings({
      bus: catalog.bus,
      secrets: createHostSecrets(secretsFile),
    });
  let hostSettings = createSettings();
  // Runs read whichever service is current: `restart` makes a new one,
  // reading the secrets file again as a restarted Host would.
  const runConfig = createRunConfig({
    catalog,
    hostSettings: { forRun: () => hostSettings.forRun() },
  });
  const scheduler = createRunScheduler({
    catalog,
    execute: (request, options) =>
      executeChatRequest(request, { ...options, runConfig }),
    prepare: runConfig.resolve,
    turns: createTurnRegistry(),
  });
  cleanups.push(() => scheduler.close());
  await catalog.applyChanges({
    chats: [{ id: "c", projectId: "p", title: "c" }],
    projects: [{ id: "p", name: "p", path: directory }],
  });
  const submit = async (id) => {
    await scheduler.submit({
      chatId: "c",
      message: { id, parts: [{ text: id, type: "text" }], role: "user" },
      requestId: id,
    });
    await until(
      () => scheduler.list("c"),
      (queue) =>
        queue.runs.some(
          (run) =>
            run.id === id && ["completed", "failed"].includes(run.status),
        ),
    );
    const run = (await scheduler.list("c")).runs.find((item) => item.id === id);
    assert.equal(run.status, "completed", run.error);
    return seen.runs.at(-1);
  };
  return {
    databasePath,
    directory,
    events,
    hostSettings,
    restart: () => {
      hostSettings = createSettings();
      return hostSettings;
    },
    secretsFile,
    submit,
    writer,
  };
};

test("a run given only a chat and a message runs with the Host's defaults and MCP servers", async () => {
  const { databasePath, directory, events, hostSettings, submit, writer } =
    await setup();
  await hostSettings.update(
    {
      mcpServers: [docsServer],
      settings: {
        changeCheckpoints: false,
        defaultModel: "gpt-5.4",
        defaultPermissionMode: "ask",
        openAiSelectedModels: ["gpt-5.5", "gpt-5.4"],
      },
    },
    { origin: "desktop-a" },
  );
  // Every client hears of it, to read the settings again.
  expect(events.at(-1)).toEqual({ kind: "hostSettings", origin: "desktop-a" });

  const run = await submit("one");
  expect(run).toMatchObject({
    model: "gpt-5.4",
    // Every chat keeps a permission mode of its own, which comes first.
    permissionMode: "full-access",
    projectPath: directory,
    provider: "openai",
  });
  expect(run.mcpServers).toEqual([
    expect.objectContaining({
      env: { DOCS_TOKEN: SECRET },
      headers: { Authorization: SECRET },
      name: "docs",
    }),
  ]);

  // No secret value is in the state database, its log or its queue.
  await writer.flush?.();
  for (const file of readdirSync(path.dirname(databasePath))) {
    if (!file.startsWith("state.db")) continue;
    expect(
      readFileSync(path.join(path.dirname(databasePath), file)).includes(
        SECRET,
      ),
    ).toBe(false);
  }
});

test("a server whose secret is gone reads as not set and is left out of runs", async () => {
  const { hostSettings, restart, secretsFile, submit } = await setup();
  await hostSettings.update({
    mcpServers: [
      docsServer,
      { ...docsServer, env: {}, headers: {}, id: "plain", name: "plain" },
    ],
    settings: { defaultModel: "gpt-5.5", openAiSelectedModels: ["gpt-5.5"] },
  });
  writeFileSync(secretsFile, JSON.stringify({ format: 1, mcpServers: {} }));
  const restarted = restart();
  const { mcpServers } = await restarted.read({ secrets: true });
  expect(
    mcpServers.map((server) => [server.id, server.secretsMissing]),
  ).toEqual([
    ["docs", true],
    ["plain", false],
  ]);
  // The run that does not need it still runs, without it.
  const run = await submit("one");
  expect(run.model).toBe("gpt-5.5");
  expect(run.mcpServers.map((server) => server.id)).toEqual(["plain"]);
});

test("only a caller that may manage the Host reads secret values", async () => {
  const { hostSettings } = await setup();
  await hostSettings.update({ mcpServers: [docsServer] });
  const read = async (scopes) => {
    const app = new Hono();
    app.use(async (c, next) => {
      c.set("principal", { kind: "device", scopes });
      await next();
    });
    registerHostSettingsRoutes(app, hostSettings);
    const response = await app.request("/api/host-settings/get", {
      body: "{}",
      headers: { "Content-Type": "application/json" },
      method: "POST",
    });
    return (await response.json()).mcpServers[0];
  };
  for (const scopes of [["view"], ["view", "operate"]]) {
    expect(await read(scopes)).toMatchObject({
      env: {},
      envKeys: ["DOCS_TOKEN"],
      headerKeys: ["Authorization"],
      headers: {},
      secretsMissing: false,
    });
  }
  expect((await read(["view", "operate", "manage"])).env).toEqual({
    DOCS_TOKEN: SECRET,
  });
});

test("an MCP edit returns its own snapshot even with a legacy replacement queued", async () => {
  const { hostSettings } = await setup();
  const { mcpRevision } = await hostSettings.read();
  const [saved] = await Promise.all([
    hostSettings.updateAndRead(
      { mcpServers: [docsServer], expectedMcpRevision: mcpRevision },
      { secrets: true },
    ),
    hostSettings.update({ mcpServers: [] }),
  ]);
  expect(saved.mcpServers).toMatchObject([docsServer]);
  const latest = await hostSettings.read();
  expect(latest.mcpServers).toEqual([]);
  expect(latest.mcpRevision).not.toBe(saved.mcpRevision);
});

test("the import happens once, and never over settings a Host has", async () => {
  const { hostSettings } = await setup();
  const desktop = {
    mcpServers: [docsServer],
    settings: { defaultModel: "gpt-5.5", openAiSelectedModels: ["gpt-5.5"] },
  };
  expect(await hostSettings.importOnce(desktop)).toEqual({ imported: true });
  expect(
    await hostSettings.importOnce({
      mcpServers: [],
      settings: { defaultModel: "other" },
    }),
  ).toEqual({ imported: false });
  const after = await hostSettings.read({ secrets: true });
  expect(after.settings.defaultModel).toBe("gpt-5.5");
  expect(after.mcpServers.map((server) => server.id)).toEqual(["docs"]);

  // A Host given settings by a client's edit is not imported into either.
  const other = await setup();
  await other.hostSettings.update({
    settings: { defaultPermissionMode: "ask" },
  });
  expect(await other.hostSettings.importOnce(desktop)).toEqual({
    imported: false,
  });
  expect((await other.hostSettings.read()).mcpServers).toEqual([]);
});

test("the submit route takes a request of only a chat, a request id and a message", async () => {
  const { chatSubmitRequestSchema } = await import(
    "@dream/protocol/schemas/chat.js"
  );
  const parsed = chatSubmitRequestSchema.parse({
    chatId: "c",
    message: { id: "m", parts: [{ text: "hi", type: "text" }], role: "user" },
    requestId: "r",
  });
  // Nothing is filled in by the schema: the Host's run configuration does it.
  for (const key of [
    "checkpointsEnabled",
    "mcpServers",
    "model",
    "permissionMode",
    "projectPath",
    "provider",
  ]) {
    expect(parsed[key]).toBeUndefined();
  }
});
