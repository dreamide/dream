// The Bot routes and service, against a real host database and a temporary
// home folder.
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, test } from "vitest";
import {
  DEFAULT_BOT_SOUL,
  getBotHomesRoot,
  isOwnBotHome,
  removeBotHome,
  slugOfBotName,
  sweepBotHomes,
  verifyBotHome,
} from "../host/bot-homes.js";
import { createBotScheduler } from "../host/bot-scheduler.js";
import { capBotPermission, createBotService } from "../host/bots.js";
import { createHostCatalog } from "../host/catalog.js";
import { configureHostDataDirectory } from "../host/host-paths.js";
import { closePersistedStateDatabase } from "../persisted-state.js";
import { createInThreadStateWriter } from "../state-writes.js";
import { registerBotRoutes } from "./bot-routes.js";
import { CLIENT_ID_HEADER } from "./catalog-routes.js";

const OWNER = "0wner0wn";
let directory = null;
afterEach(async () => {
  closePersistedStateDatabase();
  if (directory) await rm(directory, { force: true, recursive: true });
  directory = null;
});

const exists = (target) =>
  stat(target).then(
    () => true,
    () => false,
  );

const setup = async ({ writer } = {}) => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-bot-routes-"));
  configureHostDataDirectory(path.join(directory, "data"));
  const home = path.join(directory, "home");
  const events = [];
  const inThread = createInThreadStateWriter();
  const catalog = createHostCatalog({
    events: { publish: (event) => events.push(event) },
    getWriter: () => writer?.(inThread) ?? inThread,
  });
  const stopped = [];
  const running = new Set();
  const forgotten = [];
  const bots = createBotService({
    catalog,
    homeOptions: { findGitTopLevel: async () => null, home, owner: OWNER },
    projectDirectory: {
      forget: async (folder) => forgotten.push(folder),
      release: async () => {},
    },
    turns: {
      isRunning: (chatId) => running.has(chatId),
      stop: (chatId) => {
        stopped.push(chatId);
        // The turn settles a moment after it is stopped.
        setTimeout(() => running.delete(chatId), 20);
        return true;
      },
    },
  });
  const dispatched = [];
  const schedules = createBotScheduler({
    catalog,
    clock: {
      clearTimeout: () => {},
      now: () => Date.now(),
      setTimeout: () => null,
    },
    runs: {
      control: async () => {},
      dispatch: (chatId) => dispatched.push(chatId),
      initialize: async () => {},
    },
  });
  const app = new Hono();
  registerBotRoutes(app, bots, schedules, catalog);
  const call = async (route, body, clientId = "client-a") => {
    const response = await app.request(route, {
      body: JSON.stringify(body),
      headers: {
        "Content-Type": "application/json",
        [CLIENT_ID_HEADER]: clientId,
      },
      method: "POST",
    });
    const text = await response.text();
    let parsed = text;
    try {
      parsed = JSON.parse(text);
    } catch {}
    return { body: parsed, status: response.status };
  };
  return {
    call,
    catalog,
    dispatched,
    events,
    forgotten,
    home,
    running,
    stopped,
  };
};

const createInput = {
  instructions: "Summarize my inbox every morning.",
  model: "gpt-5",
  name: "Morning Digest",
  provider: "openai",
};

test("creating a bot makes its record, project, home chat and home together", async () => {
  const { call, catalog, events, home } = await setup();

  const { body, status } = await call("/api/bots", createInput);

  assert.equal(status, 200);
  const { bot } = body;
  assert.equal(bot.name, "Morning Digest");
  assert.equal(bot.permissionLimit, "auto-accept-edits");
  const listed = await catalog.list();
  assert.deepEqual(
    listed.bots.map(({ id }) => id),
    [bot.id],
  );
  const project = listed.projects.find(({ id }) => id === bot.projectId);
  assert.deepEqual(project.standalone, {
    botId: bot.id,
    createdAt: project.standalone.createdAt,
    kind: "bot",
  });
  const chat = listed.chats.find(({ id }) => id === bot.homeChatId);
  assert.equal(chat.projectId, bot.projectId);
  assert.equal(chat.title, "Morning Digest");

  assert.equal(path.dirname(project.path), getBotHomesRoot(home));
  assert.match(
    path.basename(project.path),
    new RegExp(`^morning-digest-${bot.id.slice(0, 8)}-${OWNER}$`),
  );
  assert.equal(
    await readFile(path.join(project.path, "AGENTS.md"), "utf8"),
    "# Morning Digest\n\nSummarize my inbox every morning.\n",
  );
  assert.equal(
    await readFile(path.join(project.path, "CLAUDE.md"), "utf8"),
    "@AGENTS.md\n",
  );
  assert.equal(
    await readFile(path.join(project.path, "SOUL.md"), "utf8"),
    DEFAULT_BOT_SOUL,
  );
  assert.equal(
    await readFile(path.join(project.path, "memory", "MEMORY.md"), "utf8"),
    "# Memory\n",
  );
  assert.ok(await exists(path.join(project.path, "workspace")));

  // Every client hears of the project, its chat and the bot.
  const changes = events.find(({ kind }) => kind === "changes");
  assert.equal(changes.origin, "client-a");
  assert.deepEqual(
    changes.projects.map(({ id }) => id),
    [bot.projectId],
  );
  assert.deepEqual(
    changes.chats.map(({ id }) => id),
    [bot.homeChatId],
  );
  assert.deepEqual(events.at(-1), {
    bots: [bot],
    kind: "bots",
    origin: "client-a",
    removedBotIds: [],
  });
});

test("a creation whose write fails leaves no home behind", async () => {
  const { call, catalog, home } = await setup({
    writer: (inThread) => ({
      ...inThread,
      write: async (name, payload) => {
        if (name === "bots") throw new Error("disk full");
        return inThread.write(name, payload);
      },
    }),
  });

  const { status } = await call("/api/bots", createInput);

  assert.equal(status, 500);
  assert.deepEqual(await catalog.listBots(), []);
  const root = getBotHomesRoot(home);
  assert.deepEqual(await readdir(root), []);
});

test("a bot's instructions are read back and replaced, and a rename retitles them", async () => {
  const { call, catalog, events } = await setup();
  const { bot } = (await call("/api/bots", createInput)).body;

  assert.deepEqual(
    (await call("/api/bots/instructions", { id: bot.id })).body,
    {
      instructions: "Summarize my inbox every morning.",
    },
  );

  const renamed = await call("/api/bots/update", {
    id: bot.id,
    name: "Evening Digest",
    permissionLimit: "ask",
  });
  assert.equal(renamed.body.bot.name, "Evening Digest");
  assert.equal(renamed.body.bot.permissionLimit, "ask");
  const folder = await catalog.resolveProjectPath({
    projectId: bot.projectId,
  });
  assert.equal(
    await readFile(path.join(folder, "AGENTS.md"), "utf8"),
    "# Evening Digest\n\nSummarize my inbox every morning.\n",
  );
  // The Project's name follows the Bot's.
  const renamedProject = events.filter(({ kind }) => kind === "changes").at(-1)
    .projects[0];
  assert.equal(renamedProject.name, "Evening Digest");

  await call("/api/bots/update", { id: bot.id, instructions: "Be brief." });
  assert.equal(
    await readFile(path.join(folder, "AGENTS.md"), "utf8"),
    "# Evening Digest\n\nBe brief.\n",
  );

  const image =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const withAvatar = await call("/api/bots/update", {
    avatar: { image },
    id: bot.id,
  });
  assert.equal(withAvatar.status, 200);
  assert.deepEqual(withAvatar.body.bot.avatar, { image });

  const clearedAvatar = await call("/api/bots/update", {
    avatar: {},
    id: bot.id,
  });
  assert.equal(clearedAvatar.status, 200);
  assert.deepEqual(clearedAvatar.body.bot.avatar, {});

  assert.equal(
    (
      await call("/api/bots/update", {
        avatar: { image: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" },
        id: bot.id,
      })
    ).status,
    400,
  );
});

test("removing a bot removes its rows first, then stops its turns and removes its home", async () => {
  const { call, catalog, events, forgotten, running, stopped } = await setup();
  const { bot } = (await call("/api/bots", createInput)).body;
  const other = (await call("/api/bots", { ...createInput, name: "Other" }))
    .body.bot;
  const folder = await catalog.resolveProjectPath({
    projectId: bot.projectId,
  });
  running.add(bot.homeChatId);
  running.add(other.homeChatId);

  const { body } = await call("/api/bots/remove", { id: bot.id });

  assert.deepEqual(body, { removed: true });
  assert.deepEqual(stopped, [bot.homeChatId]);
  assert.equal(running.has(bot.homeChatId), false);
  assert.equal(running.has(other.homeChatId), true);
  assert.deepEqual(forgotten, [folder]);
  const listed = await catalog.list();
  assert.deepEqual(
    listed.bots.map(({ id }) => id),
    [other.id],
  );
  assert.equal(
    listed.chats.some(({ id }) => id === bot.homeChatId),
    false,
  );
  assert.equal(await exists(folder), false);
  assert.deepEqual(events.at(-1), {
    bots: [],
    kind: "bots",
    origin: "client-a",
    removedBotIds: [bot.id],
  });
  assert.deepEqual(
    events.filter(({ kind }) => kind === "changes").at(-1).removedProjectIds,
    [bot.projectId],
  );
});

test("a missing bot is answered 404 and a bad request 400", async () => {
  const { call } = await setup();

  assert.equal((await call("/api/bots/remove", { id: "nope" })).status, 404);
  assert.equal(
    (await call("/api/bots/update", { id: "nope", name: "x" })).status,
    404,
  );
  assert.equal(
    (await call("/api/bots", { ...createInput, name: "  " })).status,
    400,
  );
  assert.equal(
    (await call("/api/bots", { ...createInput, permissionLimit: "root" }))
      .status,
    400,
  );
});

test("only homes this host made directly under the root are removed", async () => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-bot-homes-"));
  const home = path.join(directory, "home");
  const root = getBotHomesRoot(home);
  const botId = "12345678-0000-0000-0000-000000000000";
  const own = path.join(root, `bot-12345678-${OWNER}`);
  const anotherBot = path.join(root, `bot-87654321-${OWNER}`);
  const foreign = path.join(root, "bot-12345678-someone");
  const nested = path.join(root, "x", `bot-12345678-${OWNER}`);
  for (const folder of [own, anotherBot, foreign, nested])
    await mkdir(folder, { recursive: true });
  const options = { botId, home, owner: OWNER };

  assert.equal(isOwnBotHome(own, options), true);
  assert.equal(isOwnBotHome(anotherBot, options), false);
  assert.equal(isOwnBotHome(foreign, options), false);
  assert.equal(isOwnBotHome(nested, options), false);
  await assert.rejects(removeBotHome(anotherBot, options));
  await assert.rejects(removeBotHome(foreign, options));
  await assert.rejects(removeBotHome(nested, options));
  assert.equal(await removeBotHome(own, options), true);
  assert.equal(await exists(own), false);
  assert.equal(await exists(foreign), true);
});

test("a bot's name becomes a safe folder slug", () => {
  assert.equal(slugOfBotName("Morning Digest!"), "morning-digest");
  assert.equal(slugOfBotName("Café ☕ bot"), "cafe-bot");
  assert.equal(slugOfBotName("../.."), "bot");
  assert.equal(slugOfBotName("a".repeat(50)).length, 32);
});

test("a bot's MCP credentials stay on the host", async () => {
  const { call, catalog, events } = await setup();
  const server = {
    args: [],
    command: "",
    enabled: true,
    env: { TOKEN: "secret-env" },
    headers: { Authorization: "Bearer secret-header" },
    id: "mail",
    name: "mail",
    transport: "http",
    url: "https://mail.example/mcp",
  };
  const created = await call("/api/bots", {
    ...createInput,
    mcpServers: [server],
  });

  const shared = [
    JSON.stringify(created.body),
    JSON.stringify(await catalog.list()),
    JSON.stringify((await call("/api/bots/list", {})).body),
    JSON.stringify(events),
  ];
  for (const text of shared) {
    assert.equal(text.includes("secret-env"), false);
    assert.equal(text.includes("secret-header"), false);
  }
  assert.deepEqual(created.body.bot.mcpServers[0].envKeys, ["TOKEN"]);
  assert.deepEqual(created.body.bot.mcpServers[0].headerKeys, [
    "Authorization",
  ]);
  const withSecrets = await catalog.getBotWithSecrets(created.body.bot.id);
  assert.deepEqual(withSecrets.mcpServers[0].env, { TOKEN: "secret-env" });
});

test("a client's catalog changes cannot move, detach or remove a bot", async () => {
  const { call, catalog } = await setup();
  const { bot } = (await call("/api/bots", createInput)).body;
  const before = (await catalog.list()).projects.find(
    ({ id }) => id === bot.projectId,
  );

  await catalog.applyChanges({
    chats: [
      {
        deletedAt: "2026-12-02T00:00:00.000Z",
        id: bot.homeChatId,
        projectId: "elsewhere",
        title: "Renamed",
      },
    ],
    projects: [
      { ...before, path: "/somewhere/else", standalone: null, name: "X" },
    ],
  });
  await catalog.applyChanges({
    removedChatIds: [bot.homeChatId],
    removedProjectIds: [bot.projectId],
  });

  const after = await catalog.list();
  const project = after.projects.find(({ id }) => id === bot.projectId);
  assert.equal(project.path, before.path);
  assert.deepEqual(project.standalone, before.standalone);
  // Fields that are not the Bot's own still follow the client.
  assert.equal(project.name, "X");
  const chat = after.chats.find(({ id }) => id === bot.homeChatId);
  assert.equal(chat.deletedAt, null);
  assert.equal(chat.projectId, bot.projectId);
  assert.equal(chat.title, "Renamed");
  assert.deepEqual(
    after.bots.map(({ id }) => id),
    [bot.id],
  );
});

test("a home reached through a link is never written or removed", async () => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-bot-links-"));
  const home = path.join(directory, "home");
  const root = getBotHomesRoot(home);
  const outside = path.join(directory, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, "keep.txt"), "keep");
  await mkdir(root, { recursive: true });
  const botId = "abcdef12-0000-0000-0000-000000000000";
  const linked = path.join(root, `bot-abcdef12-${OWNER}`);
  await symlink(outside, linked, "junction");

  assert.equal(
    await verifyBotHome(linked, { botId, home, owner: OWNER }),
    null,
  );
  await assert.rejects(removeBotHome(linked, { botId, home, owner: OWNER }));
  assert.equal(await readFile(path.join(outside, "keep.txt"), "utf8"), "keep");
});

test("the sweep removes only this host's unowned homes past the grace period", async () => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-bot-sweep-"));
  const home = path.join(directory, "home");
  const root = getBotHomesRoot(home);
  const orphan = path.join(root, `old-11111111-${OWNER}`);
  const owned = path.join(root, `kept-22222222-${OWNER}`);
  const foreign = path.join(root, "old-33333333-someone");
  for (const folder of [orphan, owned, foreign]) {
    await mkdir(path.join(folder, "memory"), { recursive: true });
  }

  const young = await sweepBotHomes(
    { listProjectPaths: async () => [owned] },
    { home, owner: OWNER },
  );
  assert.deepEqual(young, []);
  const removed = await sweepBotHomes(
    { listProjectPaths: async () => [owned] },
    { graceMs: 0, home, now: Date.now() + 1000, owner: OWNER },
  );
  assert.deepEqual(removed, [orphan]);
  assert.equal(await exists(owned), true);
  assert.equal(await exists(foreign), true);
});

test("a new model for a bot is its project's model, which new chats start on", async () => {
  const { call, catalog, events } = await setup();
  const { bot } = (await call("/api/bots", createInput)).body;

  const updated = (
    await call("/api/bots/update", {
      id: bot.id,
      model: "claude-opus-4-1",
      modelSpeed: "fast",
      provider: "anthropic",
      reasoningEffort: "high",
    })
  ).body.bot;
  assert.equal(updated.modelSpeed, "fast");

  const project = (await catalog.list()).projects.find(
    ({ id }) => id === bot.projectId,
  );
  assert.equal(project.provider, "anthropic");
  assert.equal(project.model, "claude-opus-4-1");
  assert.equal(project.modelSpeed, "fast");
  assert.equal(project.reasoningEffort, "high");
  const changed = events.filter(({ kind }) => kind === "changes").at(-1);
  assert.equal(changed.projects[0].model, "claude-opus-4-1");
  // The home chat, the Bot's own conversation, moves to it too.
  const homeChat = await catalog.getChat(bot.homeChatId);
  assert.equal(homeChat.provider, "anthropic");
  assert.equal(homeChat.model, "claude-opus-4-1");
  assert.equal(homeChat.modelSpeed, "fast");
  assert.equal(homeChat.reasoningEffort, "high");
  assert.deepEqual(
    changed.chats.map(({ id }) => id),
    [bot.homeChatId],
  );

  // A change that leaves the model alone leaves the project alone.
  const before = events.length;
  await call("/api/bots/update", { id: bot.id, permissionLimit: "ask" });
  assert.equal(
    events.slice(before).some(({ kind }) => kind === "changes"),
    false,
  );
});

test("a Bot's limit caps the permission its turns ask for", () => {
  assert.equal(capBotPermission("full-access", "ask"), "ask");
  assert.equal(capBotPermission("ask", "full-access"), "ask");
  assert.equal(
    capBotPermission("auto-accept-edits", "auto-accept-edits"),
    "auto-accept-edits",
  );
  // An unknown or missing mode never slips past the limit.
  assert.equal(capBotPermission("yolo", "ask"), "ask");
  assert.equal(capBotPermission(undefined, "ask"), "ask");
  assert.equal(
    capBotPermission("full-access", "nonsense"),
    "auto-accept-edits",
  );
});

test("a bot's schedules are made, listed, run, changed and removed over the routes", async () => {
  const { call, dispatched, events } = await setup();
  const { body: created } = await call("/api/bots", createInput);
  const botId = created.bot.id;

  const invalid = await call("/api/bots/schedules", {
    botId,
    kind: "cron",
    prompt: "Digest",
    spec: "* * * * *",
    timezone: "UTC",
  });
  assert.equal(invalid.status, 400);
  assert.match(JSON.stringify(invalid.body), /too-frequent/);

  const made = await call("/api/bots/schedules", {
    botId,
    kind: "cron",
    prompt: "Digest",
    spec: "0 8 * * *",
    timezone: "Europe/Paris",
  });
  assert.equal(made.status, 200);
  const { schedule } = made.body;
  assert.ok(schedule.nextRunAt);
  // Every client is told, the one that made it included.
  assert.ok(
    events.some(
      (event) =>
        event.kind === "botSchedules" &&
        event.botId === botId &&
        event.origin === "client-a",
    ),
  );

  // What decides whether something must stay up for the schedules.
  assert.deepEqual((await call("/api/bots/schedules/summary", {})).body, {
    enabled: 1,
    nextRunAt: schedule.nextRunAt,
  });

  const listed = await call("/api/bots/schedules/list", { botId });
  assert.deepEqual(
    listed.body.schedules.map((item) => item.id),
    [schedule.id],
  );

  const run = await call("/api/bots/schedules/run", { id: schedule.id });
  assert.equal(run.status, 200);
  assert.deepEqual(dispatched, [run.body.chatId]);
  const busy = await call("/api/bots/schedules/run", { id: schedule.id });
  assert.equal(busy.status, 409);
  const runs = await call("/api/bots/runs", { botId });
  assert.equal(runs.body.runs[0].status, "queued");
  const pinned = await call("/api/bots/runs/pin", {
    id: runs.body.runs[0].id,
    pinned: true,
  });
  assert.equal(pinned.body.run.pinned, true);
  assert.equal(
    (await call("/api/bots/runs/pin", { id: "nope", pinned: true })).status,
    404,
  );

  const stale = await call("/api/bots/schedules/update", {
    expectedUpdatedAt: "2000-01-01T00:00:00.000Z",
    id: schedule.id,
    prompt: "Late",
  });
  assert.equal(stale.status, 409);
  const changed = await call("/api/bots/schedules/update", {
    enabled: false,
    expectedUpdatedAt: schedule.updatedAt,
    id: schedule.id,
  });
  assert.equal(changed.body.schedule.enabled, false);
  assert.equal(changed.body.schedule.nextRunAt, null);
  assert.deepEqual((await call("/api/bots/schedules/summary", {})).body, {
    enabled: 0,
    nextRunAt: null,
  });

  assert.equal(
    (await call("/api/bots/schedules/remove", { id: schedule.id })).status,
    200,
  );
  assert.equal(
    (await call("/api/bots/schedules/remove", { id: schedule.id })).status,
    404,
  );
});

test("a bot's notifications are listed, counted, marked read and claimed once over the routes", async () => {
  const { call, catalog, events } = await setup();
  const created = await call("/api/bots", createInput);
  const botId = created.body.bot.id;
  const first = await catalog.writeBotNotifications({
    botId,
    title: "First",
    type: "create",
  });
  await catalog.writeBotNotifications({
    botId,
    title: "Second",
    type: "create",
  });

  const listed = await call("/api/bots/notifications/list", { botId });
  assert.deepEqual(
    listed.body.notifications.map((item) => item.title),
    ["Second", "First"],
  );
  assert.deepEqual((await call("/api/bots/notifications/summary", {})).body, {
    runChatIds: [],
    unread: { [botId]: 2 },
  });

  const delivered = await call("/api/bots/notifications/deliver", {
    botIds: [botId],
  });
  assert.deepEqual(
    delivered.body.notifications.map((item) => item.title),
    ["First", "Second"],
  );
  assert.deepEqual(
    (
      await call(
        "/api/bots/notifications/deliver",
        { botIds: [botId] },
        "client-b",
      )
    ).body,
    { notifications: [] },
  );

  events.length = 0;
  assert.deepEqual(
    (
      await call("/api/bots/notifications/read", {
        botId,
        ids: [first.notification.id],
      })
    ).body,
    { marked: 1 },
  );
  assert.deepEqual(events, [
    { botId, kind: "botNotifications", origin: "client-a" },
  ]);
  assert.deepEqual(
    (await call("/api/bots/notifications/read", { botId })).body,
    { marked: 1 },
  );
  assert.deepEqual((await call("/api/bots/notifications/summary", {})).body, {
    runChatIds: [],
    unread: {},
  });
  assert.equal(
    (await call("/api/bots/notifications/read", { botId: "" })).status,
    400,
  );
});

test("listing bots seeds SOUL.md in an existing bot home without overwriting one", async () => {
  const { call, catalog } = await setup();
  const { bot } = (await call("/api/bots", createInput)).body;
  const project = (await catalog.list()).projects.find(
    ({ id }) => id === bot.projectId,
  );
  const soulPath = path.join(project.path, "SOUL.md");

  await rm(soulPath);
  assert.equal(await exists(soulPath), false);

  await call("/api/bots/list", {});
  assert.equal(await readFile(soulPath, "utf8"), DEFAULT_BOT_SOUL);

  await writeFile(soulPath, "# Custom Soul\n");
  await call("/api/bots/list", {});
  assert.equal(await readFile(soulPath, "utf8"), "# Custom Soul\n");
});
