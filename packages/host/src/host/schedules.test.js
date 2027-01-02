// Schedules against a real Host database, on a fake clock: a new chat at
// each time, times passed over, late starts, pausing, restarts, and the
// unread mark.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BOT_KIND } from "@dream/protocol/project-kinds.js";
import { afterEach, test } from "vitest";
import { createRunConfig } from "../api/chat/run-config.js";
import { closePersistedStateDatabase } from "../persisted-state.js";
import { createHostCatalog } from "./catalog.js";
import { configureHostDataDirectory } from "./host-paths.js";
import { createSchedules, SCHEDULE_RECHECK_MS } from "./schedules.js";
import { createInThreadStateWriter } from "./state-writes.js";

let directory = null;
const open = [];
afterEach(async () => {
  for (const schedules of open.splice(0)) await schedules.close();
  closePersistedStateDatabase();
  if (directory) await rm(directory, { force: true, recursive: true });
  directory = null;
});

const FIELDS = {
  kind: "cron",
  model: "m1",
  modelSpeed: "standard",
  permissionMode: "ask",
  projectId: "bot",
  prompt: "Morning news\nIn five points.",
  provider: "openai",
  reasoningEffort: null,
  references: [{ kind: "file", path: "topics.md" }],
  skills: [],
  spec: "0 8 * * *",
  timezone: "UTC",
};

const setup = async (at = "2026-12-01T07:00:00.000Z") => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-schedules-"));
  configureHostDataDirectory(path.join(directory, "data"));
  const events = [];
  const catalog = createHostCatalog({
    events: { publish: (event) => events.push(event) },
    getWriter: () => createInThreadStateWriter(),
  });
  const project = (id, standalone) => ({
    defaultChatPrompt: "Be brief.",
    id,
    name: id,
    path: path.join(directory, id),
    standalone,
  });
  await catalog.applyChanges({
    projects: [
      project("bot", { createdAt: at, kind: BOT_KIND }),
      project("code", null),
    ],
  });
  let time = Date.parse(at);
  let armed = null;
  const clock = {
    clearTimeout: () => {
      armed = null;
    },
    now: () => time,
    setTimeout: (_callback, ms) => {
      armed = ms;
      return 1;
    },
  };
  const dispatched = [];
  const resumed = [];
  const start = async () => {
    const schedules = createSchedules({
      catalog,
      clock,
      runConfig: createRunConfig({ catalog }),
      scheduler: {
        control: async ({ chatId }) => resumed.push(chatId),
        dispatch: (chatId) => dispatched.push(chatId),
      },
    });
    open.push(schedules);
    await schedules.start();
    return schedules;
  };
  const chats = async () =>
    (await catalog.list()).chats.sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );
  const settle = async (chat, status) => {
    const queue = (operation) =>
      catalog.runs.mutateRunQueue({ chatId: chat.id, ...operation });
    await queue({ type: "claim" });
    await queue({ id: chat.schedule.runId, status, type: "status" });
  };
  return {
    armed: () => armed,
    at: (iso) => {
      time = Date.parse(iso);
    },
    catalog,
    chats,
    dispatched,
    events,
    resumed,
    settle,
    start,
  };
};

test("each time starts a new chat of the bot, with the prompt as written", async () => {
  const host = await setup();
  const schedules = await host.start();
  assert.equal(schedules.hasUpcoming(), false);
  const created = await schedules.create(FIELDS);
  assert.equal(created.schedules[0].permissionMode, "full-access");
  assert.equal(created.schedules[0].nextAt, "2026-12-01T08:00:00.000Z");
  assert.equal(schedules.hasUpcoming(), true);
  assert.equal(host.armed(), SCHEDULE_RECHECK_MS);

  host.at("2026-12-01T08:00:01.000Z");
  await schedules.tick();
  const [chat] = await host.chats();
  assert.equal(chat.title, "Morning news");
  assert.equal(chat.chatPrompt, "Be brief.");
  assert.equal(chat.permissionMode, "full-access");
  const { runId, ...kept } = chat.schedule;
  assert.deepEqual(kept, {
    dueAt: "2026-12-01T08:00:00.000Z",
    id: created.schedules[0].id,
    late: false,
    name: "Morning news",
    skipped: null,
    startedAt: "2026-12-01T08:00:01.000Z",
    unread: true,
  });
  const run = await host.catalog.getRun(runId);
  assert.equal(run.request.permissionMode, "full-access");
  assert.deepEqual(run.request.message.parts, [
    { text: FIELDS.prompt, type: "text" },
  ]);
  assert.deepEqual(run.request.projectReferences, FIELDS.references);
  assert.deepEqual(host.dispatched, [chat.id]);
  assert.ok(
    host.events.some(
      (event) => event.kind === "schedules" && event.projectId === "bot",
    ),
  );

  await host.settle(chat, "completed");
  host.at("2026-12-02T08:00:00.000Z");
  await schedules.tick();
  assert.equal((await host.chats()).length, 2);
});

test("a time passed over while the last chat waits is noted, then moves to the next chat", async () => {
  const host = await setup();
  const schedules = await host.start();
  await schedules.create(FIELDS);
  host.at("2026-12-01T08:00:00.000Z");
  await schedules.tick();
  const [first] = await host.chats();
  await host.settle(first, "waiting");
  for (const day of ["02", "03"]) {
    host.at(`2026-12-${day}T08:00:00.000Z`);
    await schedules.tick();
  }
  assert.equal((await host.chats()).length, 1);
  const skipped = {
    chatId: first.id,
    chatStartedAt: "2026-12-01T08:00:00.000Z",
    count: 2,
    lastAt: "2026-12-03T08:00:00.000Z",
    reason: "waiting",
  };
  const listed = () => schedules.list({ projectId: "bot" });
  assert.deepEqual((await listed()).schedules[0].skipped, skipped);

  await host.settle(first, "completed");
  host.at("2026-12-04T08:00:00.000Z");
  await schedules.tick();
  assert.deepEqual((await host.chats())[1].schedule.skipped, skipped);
  assert.equal((await listed()).schedules[0].skipped, null);
});

test("times missed while the Host was down start one late chat", async () => {
  const host = await setup();
  const before = await host.start();
  await before.create(FIELDS);
  await before.close();
  host.at("2026-12-04T10:42:00.000Z");
  const after = await host.start();
  const chats = await host.chats();
  assert.equal(chats.length, 1);
  assert.equal(chats[0].schedule.late, true);
  assert.equal(chats[0].schedule.dueAt, "2026-12-01T08:00:00.000Z");
  const { schedules } = await after.list({ projectId: "bot" });
  assert.equal(schedules[0].nextAt, "2026-12-05T08:00:00.000Z");

  // Stopped again before the prompt was sent: the chat goes on.
  await after.close();
  await host.start();
  assert.deepEqual(host.resumed, [chats[0].id]);
});

test("a one-off schedule starts one chat and stays, done", async () => {
  const host = await setup();
  const schedules = await host.start();
  await schedules.create({
    ...FIELDS,
    kind: "once",
    spec: "2026-12-01T09:00:00.000Z",
  });
  host.at("2026-12-01T09:00:00.000Z");
  await schedules.tick();
  await schedules.tick();
  assert.equal((await host.chats()).length, 1);
  const [done] = (await schedules.list({ projectId: "bot" })).schedules;
  assert.deepEqual([done.enabled, done.nextAt], [true, null]);
  assert.equal(schedules.hasUpcoming(), false);
});

test("pausing, editing, starting now and deleting", async () => {
  const host = await setup();
  const schedules = await host.start();
  const { projectId: _projectId, ...fields } = FIELDS;
  const [{ id }] = (await schedules.create(FIELDS)).schedules;
  await schedules.pause({ id, paused: true });
  assert.equal(schedules.hasUpcoming(), false);
  // An edit leaves it paused and updates its title.
  const edited = await schedules.update({
    ...fields,
    id,
    spec: "0 9 * * *",
    title: "Daily briefing",
  });
  assert.equal(edited.schedules[0].nextAt, null);
  assert.equal(edited.schedules[0].title, "Daily briefing");

  // Started by the user, twice, whatever its times or its last chat.
  await schedules.startNow({ id });
  await schedules.startNow({ id });
  const chats = await host.chats();
  assert.equal(chats.length, 2);
  assert.equal(chats[0].title, "Daily briefing");
  assert.equal(chats[0].schedule.name, "Daily briefing");
  assert.equal(chats[0].schedule.dueAt, null);

  const resumed = await schedules.pause({ id, paused: false });
  assert.equal(resumed.schedules[0].nextAt, "2026-12-01T09:00:00.000Z");
  assert.deepEqual((await schedules.remove({ id })).schedules, []);
  // Its chats stay.
  assert.equal((await host.chats()).length, 2);
  await assert.rejects(schedules.startNow({ id }), /not found/);
});

test("only a bot has schedules, at times that can come", async () => {
  const host = await setup();
  const schedules = await host.start();
  await assert.rejects(
    schedules.create({ ...FIELDS, projectId: "code" }),
    /Only a bot/,
  );
  await assert.rejects(
    schedules.create({ ...FIELDS, spec: "* * * * *" }),
    /five minutes/,
  );
  await assert.rejects(
    schedules.create({
      ...FIELDS,
      kind: "once",
      spec: "2026-11-01T00:00:00.000Z",
    }),
    /still to come/,
  );
});

test("a chat is unread until seen, and again after its next turn; client writes keep its schedule", async () => {
  const host = await setup();
  const schedules = await host.start();
  const [{ id }] = (await schedules.create(FIELDS)).schedules;
  const { chatId } = await schedules.startNow({ id });
  const unread = async () =>
    (await host.catalog.getChat(chatId)).schedule.unread;
  assert.equal(await unread(), true);
  await host.catalog.housekeepChat({ chatId, type: "seen" });
  assert.equal(await unread(), false);
  assert.equal(
    await host.catalog.housekeepChat({ chatId, type: "seen" }),
    null,
  );
  await host.catalog.housekeepChat({ chatId, type: "touch" });
  assert.equal(await unread(), true);

  const { schedule: _schedule, ...chat } = await host.catalog.getChat(chatId);
  await host.catalog.applyChanges({ chats: [{ ...chat, title: "Mine" }] });
  const written = await host.catalog.getChat(chatId);
  assert.equal(written.title, "Mine");
  assert.equal(written.schedule.id, id);
});

test("deleting the bot deletes its schedules", async () => {
  const host = await setup();
  const schedules = await host.start();
  await schedules.create(FIELDS);
  await host.catalog.applyChanges({ removedProjectIds: ["bot"] });
  host.at("2026-12-02T08:00:00.000Z");
  await schedules.tick();
  assert.equal(schedules.hasUpcoming(), false);
  assert.deepEqual(await host.chats(), []);
});
