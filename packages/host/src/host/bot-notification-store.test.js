// Bot notifications against a real host database: what a run makes and what
// it does not, messages and their limit, read state and delivery claims.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";
import {
  closePersistedStateDatabase,
  getPersistedStateDatabase,
} from "../persisted-state.js";
import { BOT_NOTIFICATIONS_PER_HOUR } from "./bot-notification-store.js";
import { createBotScheduler } from "./bot-scheduler.js";
import { createHostCatalog } from "./catalog.js";
import { configureHostDataDirectory } from "./host-paths.js";
import { createInThreadStateWriter } from "./state-writes.js";

let directory = null;
const schedulers = [];
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) scheduler.close();
  closePersistedStateDatabase();
  if (directory) await rm(directory, { force: true, recursive: true });
  directory = null;
});

const setup = async () => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-bot-notifications-"));
  configureHostDataDirectory(path.join(directory, "data"));
  const events = [];
  const catalog = createHostCatalog({
    events: { publish: (event) => events.push(event) },
    getWriter: () => createInThreadStateWriter(),
  });
  const now = new Date().toISOString();
  for (const id of ["b1", "b2"])
    await catalog.bots.writeBot({
      bot: {
        id,
        mcpServers: [],
        model: "m",
        name: id,
        permissionLimit: "auto-accept-edits",
        provider: "openai",
      },
      chat: {
        createdAt: now,
        id: `home-${id}`,
        projectId: `p-${id}`,
        title: id,
      },
      project: {
        id: `p-${id}`,
        name: id,
        path: path.join(directory, id),
        standalone: { botId: id, createdAt: now, kind: "bot" },
      },
      type: "create",
    });
  const scheduler = createBotScheduler({
    catalog,
    deleteCheckpoints: async () => {},
    runs: {
      control: async ({ action, chatId }) =>
        catalog.runs.mutateRunQueue({ chatId, type: action }),
      dispatch: () => {},
      initialize: async () => {},
    },
  });
  schedulers.push(scheduler);
  await scheduler.start();
  const { schedule } = await scheduler.create({
    botId: "b1",
    kind: "interval",
    prompt: "Check the news\nand say what changed",
    spec: "60",
    timezone: "UTC",
  });
  const database = () => getPersistedStateDatabase();
  /** A run of the schedule, claimed: its turn has started. */
  const startRun = async () => {
    const { chatId } = await scheduler.runNow({ id: schedule.id });
    const run = database()
      .prepare("SELECT * FROM bot_runs WHERE chat_id = ?")
      .get(chatId);
    await catalog.runs.mutateRunQueue({ chatId, type: "claim" });
    events.length = 0;
    return run;
  };
  const status = (run, value, error) =>
    catalog.runs.mutateRunQueue({
      chatId: run.chat_id,
      error,
      id: run.run_id,
      status: value,
      type: "status",
    });
  const notifications = (botId = "b1") =>
    catalog.bots.listBotNotifications(botId);
  const notifiedEvents = () =>
    events.filter((event) => event.kind === "botNotifications");
  return {
    catalog,
    database,
    events,
    notifications,
    notifiedEvents,
    startRun,
    status,
  };
};

test("a run that ends well, or that its user stopped, notifies nobody", async () => {
  const { notifications, notifiedEvents, startRun, status } = await setup();
  await status(await startRun(), "completed");
  await status(await startRun(), "cancelled", "Stopped.");
  assert.deepEqual(await notifications(), []);
  assert.deepEqual(notifiedEvents(), []);
});

test("a run that fails tells its user why, in the same write, and is marked as having notified", async () => {
  const { database, notifications, notifiedEvents, startRun, status } =
    await setup();
  const run = await startRun();
  await status(run, "failed", "Approval expired.");
  const [notification] = await notifications();
  assert.equal(notification.kind, "failed");
  assert.equal(notification.body, "Approval expired.");
  assert.equal(notification.runId, run.id);
  assert.equal(notification.chatId, run.chat_id);
  assert.equal(notification.readAt, null);
  assert.ok(notification.title.length > 0);
  assert.deepEqual(notifiedEvents(), [
    { botId: "b1", kind: "botNotifications", origin: "host" },
  ]);
  assert.equal(
    database().prepare("SELECT notified FROM bot_runs WHERE id = ?").get(run.id)
      .notified,
    1,
  );
});

test("a run waiting on an approval says so, each time it starts waiting", async () => {
  const { notifications, startRun, status } = await setup();
  const run = await startRun();
  await status(run, "waiting");
  await status(run, "running");
  await status(run, "waiting");
  const list = await notifications();
  assert.deepEqual(
    list.map((item) => [item.kind, item.urgency]),
    [
      ["approval", "high"],
      ["approval", "high"],
    ],
  );
});

test("a run the host stopped tells its user, when it stops and at recovery", async () => {
  const { catalog, notifications, startRun, status } = await setup();
  await status(await startRun(), "interrupted");
  const live = await startRun();
  await catalog.runs.mutateRunQueue({ type: "recover" });
  const list = await notifications();
  assert.equal(list.length, 2);
  assert.ok(list.every((item) => item.kind === "failed"));
  assert.match(
    list.find((item) => item.runId === live.id).body,
    /Host stopped/,
  );
});

test("a turn's message is sent, limited per hour, and keeps only a run of its own Bot", async () => {
  const { catalog, notifications, startRun } = await setup();
  const run = await startRun();
  const sent = await catalog.bots.writeBotNotifications(
    {
      body: "Two new issues.",
      botId: "b2",
      chatId: "home-b2",
      runId: run.id,
      title: "Heads up",
      type: "create",
      urgency: "low",
    },
    { origin: "x" },
  );
  assert.equal(sent.botId, "b2");
  assert.equal(sent.notification.runId, null);
  assert.equal(sent.notification.chatId, "home-b2");
  assert.equal(sent.notification.urgency, "low");
  assert.deepEqual(await notifications(), []);

  for (let index = 1; index < BOT_NOTIFICATIONS_PER_HOUR; index += 1)
    await catalog.bots.writeBotNotifications({
      botId: "b2",
      title: `n${index}`,
      type: "create",
    });
  assert.deepEqual(
    await catalog.bots.writeBotNotifications({
      botId: "b2",
      title: "one too many",
      type: "create",
    }),
    { refused: "rate-limit" },
  );
  // An hour later it may again.
  const later = new Date(Date.now() + 3_700_000).toISOString();
  assert.ok(
    (
      await catalog.bots.writeBotNotifications({
        botId: "b2",
        now: later,
        title: "later",
        type: "create",
      })
    ).notification,
  );
  assert.deepEqual(
    await catalog.bots.writeBotNotifications({
      botId: "gone",
      title: "x",
      type: "create",
    }),
    { refused: "not-found" },
  );
});

test("read state is the host's: marking read changes every client's count and tells them", async () => {
  const { catalog, events } = await setup();
  const ids = [];
  for (const title of ["a", "b", "c"])
    ids.push(
      (
        await catalog.bots.writeBotNotifications({
          botId: "b1",
          title,
          type: "create",
        })
      ).notification.id,
    );
  await catalog.bots.writeBotNotifications({
    botId: "b2",
    title: "d",
    type: "create",
  });
  assert.deepEqual((await catalog.bots.botNotificationSummary()).unread, {
    b1: 3,
    b2: 1,
  });
  events.length = 0;
  assert.equal(
    (
      await catalog.bots.writeBotNotifications(
        { botId: "b1", ids: [ids[0], "other"], type: "read" },
        { origin: "client-a" },
      )
    ).marked,
    1,
  );
  assert.deepEqual(events, [
    { botId: "b1", kind: "botNotifications", origin: "client-a" },
  ]);
  // Another Bot's notification is not this Bot's to mark.
  await catalog.bots.writeBotNotifications({
    botId: "b2",
    ids: [ids[1]],
    type: "read",
  });
  await catalog.bots.writeBotNotifications({ botId: "b1", type: "read" });
  assert.deepEqual((await catalog.bots.botNotificationSummary()).unread, {
    b2: 1,
  });
  events.length = 0;
  // Nothing left to mark tells nobody.
  assert.equal(
    (await catalog.bots.writeBotNotifications({ botId: "b1", type: "read" }))
      .marked,
    0,
  );
  assert.deepEqual(events, []);
});

test("delivery is claimed once: whoever claims first shows it, oldest first, and a read one is not shown", async () => {
  const { catalog } = await setup();
  const create = (title, now) =>
    catalog.bots.writeBotNotifications({
      botId: "b1",
      now,
      title,
      type: "create",
    });
  await create("second", "2026-12-01T10:02:00.000Z");
  await create("first", "2026-12-01T10:01:00.000Z");
  const read = await create("read already", "2026-12-01T10:03:00.000Z");
  await catalog.bots.writeBotNotifications({
    botId: "b1",
    ids: [read.notification.id],
    type: "read",
  });
  const [one, two] = await Promise.all([
    catalog.bots.writeBotNotifications({ botIds: ["b1"], type: "deliver" }),
    catalog.bots.writeBotNotifications({ botIds: ["b1"], type: "deliver" }),
  ]);
  const shown = [...one.notifications, ...two.notifications];
  assert.deepEqual(
    shown.map((item) => item.title),
    ["first", "second"],
  );
  assert.ok(one.notifications.length === 0 || two.notifications.length === 0);
  // A client connecting later has nothing left to show.
  assert.deepEqual(
    (
      await catalog.bots.writeBotNotifications({
        botIds: ["b1"],
        type: "deliver",
      })
    ).notifications,
    [],
  );
  await create("new", "2026-12-01T10:04:00.000Z");
  assert.deepEqual(
    (
      await catalog.bots.writeBotNotifications({
        botIds: ["b1"],
        type: "deliver",
      })
    ).notifications.map((item) => item.title),
    ["new"],
  );
});

test("a Bot keeps its newest notifications only", async () => {
  const { catalog, database } = await setup();
  const base = Date.parse("2026-01-01T00:00:00.000Z");
  for (let index = 0; index < 205; index += 1)
    await catalog.bots.writeBotNotifications({
      botId: "b1",
      // Spread out, past the hourly limit.
      now: new Date(base + index * 3_600_000).toISOString(),
      title: `n${index}`,
      type: "create",
    });
  const kept = database()
    .prepare(
      "SELECT title FROM bot_notifications WHERE bot_id = 'b1' ORDER BY created_at",
    )
    .all();
  assert.equal(kept.length, 200);
  assert.equal(kept[0].title, "n5");
});

test("a client claims only the Bots it knows: another Bot's stay for a client that knows it", async () => {
  const { catalog } = await setup();
  await catalog.bots.writeBotNotifications({
    botId: "b1",
    title: "one",
    type: "create",
  });
  await catalog.bots.writeBotNotifications({
    botId: "b2",
    title: "two",
    type: "create",
  });
  const deliver = (botIds) =>
    catalog.bots
      .writeBotNotifications({ botIds, type: "deliver" })
      .then(({ notifications }) => notifications.map((item) => item.title));
  assert.deepEqual(await deliver([]), []);
  assert.deepEqual(await deliver(["b1"]), ["one"]);
  assert.deepEqual(await deliver(["b1", "b2"]), ["two"]);
});

test("a task a run delegated waits on an approval as the run, opening the task's chat; how it ends is the run's to say", async () => {
  const { catalog, database, notifications, startRun } = await setup();
  const run = await startRun();
  const parent = database()
    .prepare("SELECT request FROM chat_runs WHERE id = ?")
    .get(run.run_id);
  const request = JSON.parse(parent.request);
  // A delegated task's Chat run, as the delegation store queues it.
  database()
    .prepare(
      "INSERT INTO chats (id, project_id, title, metadata, created_at, updated_at) VALUES ('task-chat', 'p-b1', 'Task', '{}', ?, ?)",
    )
    .run(new Date().toISOString(), new Date().toISOString());
  database()
    .prepare(
      "INSERT INTO chat_runs (id, chat_id, position, status, request, created_at, updated_at) VALUES ('task-run', 'task-chat', 1, 'running', ?, ?, ?)",
    )
    .run(
      JSON.stringify({
        ...request,
        botRun: { ...request.botRun, delegated: true },
      }),
      new Date().toISOString(),
      new Date().toISOString(),
    );
  const status = (value, error) =>
    catalog.runs.mutateRunQueue({
      chatId: "task-chat",
      error,
      id: "task-run",
      status: value,
      type: "status",
    });
  await status("waiting");
  await status("failed", "Broke.");
  const list = await notifications();
  assert.deepEqual(
    list.map((item) => [item.kind, item.runId, item.chatId]),
    [["approval", run.id, "task-chat"]],
  );
});

test("the summary names the chats that are Bot runs'", async () => {
  const { catalog, startRun } = await setup();
  const run = await startRun();
  assert.deepEqual((await catalog.bots.botNotificationSummary()).runChatIds, [
    run.chat_id,
  ]);
});

test("the inbox lists every notification a Bot keeps, and one added in the same instant as the rest stays", async () => {
  const { catalog, database } = await setup();
  const now = "2026-01-01T00:00:00.000Z";
  const insert = database().prepare(
    "INSERT INTO bot_notifications (id, bot_id, kind, title, created_at) VALUES (?, 'b2', 'failed', ?, ?)",
  );
  for (let index = 0; index < 205; index += 1)
    insert.run(`old-${index}`, `n${index}`, now);
  const { notification } = await catalog.bots.writeBotNotifications({
    botId: "b2",
    now,
    title: "latest",
    type: "create",
  });
  const list = await catalog.bots.listBotNotifications("b2");
  assert.equal(list.length, 200);
  assert.equal(list[0].id, notification.id);
});
