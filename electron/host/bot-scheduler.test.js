// The bot scheduler against a real host database, on a fake clock: firing,
// deduplication, missed times across a restart, overlap, limits, daylight
// saving, disabling and Run now.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";
import {
  closePersistedStateDatabase,
  getPersistedStateDatabase,
} from "../persisted-state.js";
import { createInThreadStateWriter } from "../state-writes.js";
import { BOT_RUN_SKIP_REASONS } from "./bot-schedule-store.js";
import {
  BOT_SCHEDULER_RECHECK_MS,
  BotScheduleInvalidError,
  BotScheduleNotFoundError,
  BotScheduleRefusedError,
  createBotScheduler,
} from "./bot-scheduler.js";
import { createHostCatalog } from "./catalog.js";
import { configureHostDataDirectory } from "./host-paths.js";

const MINUTE = 60_000;
let directory = null;
const schedulers = [];
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) scheduler.close();
  closePersistedStateDatabase();
  if (directory) await rm(directory, { force: true, recursive: true });
  directory = null;
});

const createClock = (iso) => {
  let time = Date.parse(iso);
  const timers = new Map();
  let nextId = 1;
  return {
    advance: (ms) => {
      time += ms;
    },
    clearTimeout: (id) => timers.delete(id),
    now: () => time,
    setTimeout: (callback, ms) => {
      const id = nextId++;
      timers.set(id, { callback, ms });
      return id;
    },
    set: (value) => {
      time = Date.parse(value);
    },
    /** How many timers are armed. */
    armed: () => timers.size,
    /** The wait of the one timer armed, or null. */
    waiting: () => [...timers.values()].at(-1)?.ms ?? null,
  };
};

const setup = async ({ at = "2026-12-01T10:00:00.000Z", limits } = {}) => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-bot-scheduler-"));
  configureHostDataDirectory(path.join(directory, "data"));
  const events = [];
  const catalog = createHostCatalog({
    events: { publish: (event) => events.push(event) },
    getWriter: () => createInThreadStateWriter(),
  });
  const now = new Date(at).toISOString();
  await catalog.writeBot({
    bot: {
      id: "b1",
      mcpServers: [],
      model: "m",
      name: "Ann",
      permissionLimit: "auto-accept-edits",
      provider: "openai",
    },
    chat: { createdAt: now, id: "home", projectId: "p1", title: "Ann" },
    project: {
      id: "p1",
      name: "Ann",
      path: path.join(directory, "home"),
      standalone: { botId: "b1", createdAt: now, kind: "bot" },
    },
    type: "create",
  });
  const clock = createClock(at);
  const dispatched = [];
  const resumed = [];
  const runs = {
    // Run recovery at start pauses every queue and interrupts live runs.
    initialize: () => catalog.mutateRunQueue({ type: "recover" }),
    dispatch: (chatId) => dispatched.push(chatId),
    control: async ({ action, chatId }) => {
      await catalog.mutateRunQueue({ chatId, type: action });
      resumed.push(chatId);
    },
  };
  let ids = 0;
  const start = async () => {
    const scheduler = createBotScheduler({
      catalog,
      clock,
      createId: () => `id-${++ids}`,
      limits,
      runs,
    });
    schedulers.push(scheduler);
    await scheduler.start();
    return scheduler;
  };
  const database = () => getPersistedStateDatabase();
  const chatRun = (runId) =>
    database().prepare("SELECT * FROM chat_runs WHERE id = ?").get(runId);
  const setRun = (runId, status) =>
    database()
      .prepare("UPDATE chat_runs SET status = ? WHERE id = ?")
      .run(status, runId);
  const botRuns = () =>
    database().prepare("SELECT * FROM bot_runs ORDER BY fired_at, id").all();
  const schedule = async (id) => catalog.getBotSchedule(id);
  return {
    botRuns,
    catalog,
    chatRun,
    clock,
    database,
    dispatched,
    events,
    resumed,
    schedule,
    setRun,
    start,
  };
};

const hourly = {
  botId: "b1",
  kind: "interval",
  prompt: "Check the news",
  spec: "60",
  timezone: "UTC",
};

test("a schedule fires at its time: a run chat in the Bot's project, its run queued at the Bot's limit and dispatched", async () => {
  const { botRuns, catalog, chatRun, clock, dispatched, events, start } =
    await setup();
  const scheduler = await start();
  const { schedule } = await scheduler.create(hourly, { origin: "client-a" });
  assert.equal(schedule.nextRunAt, "2026-12-01T11:00:00.000Z");
  assert.ok(
    events.some(
      (event) => event.kind === "botSchedules" && event.botId === "b1",
    ),
  );

  clock.advance(59 * MINUTE);
  await scheduler.tick();
  assert.equal(botRuns().length, 0);

  clock.advance(MINUTE);
  await scheduler.tick();
  const [run] = botRuns();
  assert.equal(run.status, "queued");
  assert.equal(run.trigger, "schedule");
  assert.equal(run.scheduled_for, "2026-12-01T11:00:00.000Z");
  assert.deepEqual(dispatched, [run.chat_id]);

  const chat = await catalog.getChat(run.chat_id);
  assert.equal(chat.projectId, "p1");
  assert.equal(chat.title, "Check the news");
  const request = JSON.parse(chatRun(run.run_id).request);
  assert.equal(request.permissionMode, "auto-accept-edits");
  assert.equal(request.model, "m");
  assert.equal(request.provider, "openai");
  assert.equal(request.message.parts[0].text, "Check the news");
  assert.deepEqual(request.botRun, {
    botRunId: run.id,
    scheduleId: schedule.id,
    scheduledFor: "2026-12-01T11:00:00.000Z",
  });
  assert.ok(
    events.some(
      (event) =>
        event.kind === "changes" &&
        event.chats.some((item) => item.id === run.chat_id),
    ),
  );
  assert.equal(
    (await catalog.getBotSchedule(schedule.id)).nextRunAt,
    "2026-12-01T12:00:00.000Z",
  );
});

test("an occurrence fires once: a second firing of it is stale or finds its claim", async () => {
  const { botRuns, catalog, clock, database, start } = await setup();
  const scheduler = await start();
  const { schedule } = await scheduler.create(hourly);
  clock.advance(60 * MINUTE);
  // Two ticks at once share one pass.
  await Promise.all([scheduler.tick(), scheduler.tick()]);
  assert.equal(botRuns().length, 1);

  const fire = () =>
    catalog.writeBotSchedule({
      expectedUpdatedAt: schedule.updatedAt,
      id: schedule.id,
      ids: { botRunId: "again", chatId: "again", runId: "again" },
      nextRunAt: "2026-12-01T12:00:00.000Z",
      now: new Date(clock.now()).toISOString(),
      occurrence: "2026-12-01T11:00:00.000Z",
      type: "fire",
    });
  // The schedule moved on since it was read.
  assert.equal((await fire()).status, "stale");
  // Even put back, the occurrence is already claimed.
  database()
    .prepare("UPDATE bot_schedules SET next_run_at = ? WHERE id = ?")
    .run("2026-12-01T11:00:00.000Z", schedule.id);
  assert.equal((await fire()).status, "duplicate");
  assert.equal(botRuns().length, 1);
  assert.equal(await catalog.getChat("again"), null);
});

test("a run-once schedule missed while the Host was down runs once, and never replays the backlog", async () => {
  const { botRuns, clock, schedule, start } = await setup();
  const first = await start();
  const { schedule: created } = await first.create(hourly);
  first.close();

  // Down for five hours: five times passed.
  clock.advance(5 * 60 * MINUTE + 10 * MINUTE);
  await start();
  const runs = botRuns();
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "queued");
  assert.equal(runs[0].scheduled_for, "2026-12-01T11:00:00.000Z");
  assert.equal(
    (await schedule(created.id)).nextRunAt,
    "2026-12-01T16:00:00.000Z",
  );
});

test("a skip schedule missed while the Host was down records the miss and moves on", async () => {
  const { botRuns, clock, dispatched, schedule, start } = await setup();
  const first = await start();
  const { schedule: created } = await first.create({
    ...hourly,
    missedPolicy: "skip",
  });
  first.close();

  clock.advance(3 * 60 * MINUTE);
  await start();
  const [run] = botRuns();
  assert.equal(run.status, "missed");
  assert.equal(run.reason, BOT_RUN_SKIP_REASONS.missed);
  assert.equal(run.run_id, null);
  assert.deepEqual(dispatched, []);
  assert.equal(
    (await schedule(created.id)).nextRunAt,
    "2026-12-01T14:00:00.000Z",
  );
});

test("a run queued and never started goes on after a restart; an interrupted one waits", async () => {
  const { botRuns, catalog, clock, resumed, setRun, start } = await setup();
  const first = await start();
  await first.create(hourly);
  await first.create({ ...hourly, prompt: "Second" });
  clock.advance(60 * MINUTE);
  await first.tick();
  const [queued, interrupted] = botRuns();
  // One was running when the Host stopped.
  setRun(interrupted.run_id, "running");
  first.close();

  await start();
  assert.deepEqual(resumed, [queued.chat_id]);
  assert.equal((await catalog.runQueue(queued.chat_id)).paused, false);
  const stopped = await catalog.runQueue(interrupted.chat_id);
  assert.equal(stopped.paused, true);
  assert.equal(stopped.runs[0].status, "interrupted");
});

test("a schedule whose previous run is still going skips, and says why", async () => {
  const { botRuns, clock, start } = await setup();
  const scheduler = await start();
  await scheduler.create(hourly);
  clock.advance(60 * MINUTE);
  await scheduler.tick();
  clock.advance(60 * MINUTE);
  await scheduler.tick();
  const [first, second] = botRuns();
  assert.equal(first.status, "queued");
  assert.equal(second.status, "skipped");
  assert.equal(second.reason, BOT_RUN_SKIP_REASONS.overlap);
  assert.equal(second.chat_id, null);
});

test("runs per hour are limited per Bot and per schedule", async () => {
  const { botRuns, clock, setRun, start } = await setup({
    limits: { perBotPerHour: 2, perSchedulePerHour: 1 },
  });
  const scheduler = await start();
  const { schedule: often } = await scheduler.create({ ...hourly, spec: "5" });
  await scheduler.create({ ...hourly, spec: "5", prompt: "Two" });
  await scheduler.create({ ...hourly, spec: "5", prompt: "Three" });
  clock.advance(5 * MINUTE);
  await scheduler.tick();
  // Two start; the third is over the Bot's limit.
  assert.deepEqual(
    botRuns()
      .map((run) => [run.status, run.reason])
      .sort(),
    [
      ["queued", null],
      ["queued", null],
      ["skipped", BOT_RUN_SKIP_REASONS.botLimit],
    ],
  );
  for (const run of botRuns()) if (run.run_id) setRun(run.run_id, "completed");

  clock.advance(5 * MINUTE);
  await scheduler.tick();
  const latest = botRuns().filter((run) => run.schedule_id === often.id);
  assert.equal(latest.at(-1).status, "skipped");
  assert.equal(latest.at(-1).reason, BOT_RUN_SKIP_REASONS.scheduleLimit);
});

test("a cron schedule follows its timezone across a daylight-saving change", async () => {
  const { botRuns, clock, schedule, start } = await setup({
    at: "2026-03-07T12:00:00.000Z",
  });
  const scheduler = await start();
  const { schedule: created } = await scheduler.create({
    ...hourly,
    kind: "cron",
    spec: "30 2 * * *",
    timezone: "America/New_York",
  });
  // 02:30 does not exist on 2026-03-08 in New York: 03:00 local.
  assert.equal(created.nextRunAt, "2026-03-08T07:00:00.000Z");
  clock.set("2026-03-08T07:00:00.000Z");
  await scheduler.tick();
  assert.equal(botRuns().length, 1);
  assert.equal(
    (await schedule(created.id)).nextRunAt,
    "2026-03-09T06:30:00.000Z",
  );
});

test("a schedule disabled while due does not fire, even when it was read as due", async () => {
  const { botRuns, catalog, clock, start } = await setup();
  const scheduler = await start();
  const { schedule } = await scheduler.create(hourly);
  clock.advance(60 * MINUTE);
  const [due] = await catalog.dueBotSchedules(
    new Date(clock.now()).toISOString(),
  );
  const { schedule: disabled } = await scheduler.update({
    enabled: false,
    id: schedule.id,
  });
  assert.equal(disabled.nextRunAt, null);
  const result = await catalog.writeBotSchedule({
    expectedUpdatedAt: due.updatedAt,
    id: due.id,
    ids: { botRunId: "x", chatId: "x", runId: "x" },
    nextRunAt: null,
    occurrence: due.nextRunAt,
    type: "fire",
  });
  assert.equal(result.status, "stale");
  await scheduler.tick();
  assert.equal(botRuns().length, 0);

  // Enabled again, it runs from its next time after now.
  const { schedule: enabled } = await scheduler.update({
    enabled: true,
    id: schedule.id,
  });
  assert.equal(enabled.nextRunAt, "2026-12-01T12:00:00.000Z");
});

test("a one-off schedule runs once and is then disabled", async () => {
  const { botRuns, clock, schedule, start } = await setup();
  const scheduler = await start();
  const { schedule: created } = await scheduler.create({
    ...hourly,
    kind: "once",
    spec: "2026-12-01T10:30:00.000Z",
  });
  clock.advance(30 * MINUTE);
  await scheduler.tick();
  assert.equal(botRuns().length, 1);
  const after = await schedule(created.id);
  assert.equal(after.enabled, false);
  assert.equal(after.nextRunAt, null);
});

test("Run now starts a run outside the schedule's times, not while the last one is going", async () => {
  const { botRuns, dispatched, schedule, start } = await setup();
  const scheduler = await start();
  const { schedule: created } = await scheduler.create(hourly);
  const { chatId } = await scheduler.runNow({ id: created.id });
  const [run] = botRuns();
  assert.equal(run.trigger, "manual");
  assert.equal(run.scheduled_for, null);
  assert.deepEqual(dispatched, [chatId]);
  await assert.rejects(
    scheduler.runNow({ id: created.id }),
    (error) =>
      error instanceof BotScheduleRefusedError && error.code === "overlap",
  );
  // Its times are untouched.
  assert.equal(
    (await schedule(created.id)).nextRunAt,
    "2026-12-01T11:00:00.000Z",
  );
});

test("what cannot be saved is refused with its reason", async () => {
  const { start } = await setup();
  const scheduler = await start();
  await assert.rejects(
    scheduler.create({ ...hourly, spec: "1" }),
    (error) =>
      error instanceof BotScheduleInvalidError && error.code === "too-frequent",
  );
  await assert.rejects(
    scheduler.create({ ...hourly, prompt: "  " }),
    (error) =>
      error instanceof BotScheduleInvalidError &&
      error.code === "invalid-prompt",
  );
});

test("Run now counts against the limits, and a missing schedule is not found", async () => {
  const { setRun, botRuns, start } = await setup({
    limits: { perBotPerHour: 5, perSchedulePerHour: 1 },
  });
  const scheduler = await start();
  const { schedule: created } = await scheduler.create(hourly);
  await scheduler.runNow({ id: created.id });
  setRun(botRuns()[0].run_id, "completed");
  await assert.rejects(
    scheduler.runNow({ id: created.id }),
    (error) =>
      error instanceof BotScheduleRefusedError &&
      error.code === "schedule-limit",
  );
  await assert.rejects(
    scheduler.runNow({ id: "nope" }),
    BotScheduleNotFoundError,
  );
});

test("a change made from a stale read is refused, and changes merge with the schedule as it is", async () => {
  const { start } = await setup();
  const scheduler = await start();
  const { schedule: created } = await scheduler.create(hourly);
  const { schedule: renamed } = await scheduler.update({
    expectedUpdatedAt: created.updatedAt,
    id: created.id,
    prompt: "Renamed",
  });
  assert.equal(renamed.prompt, "Renamed");
  assert.equal(renamed.spec, hourly.spec);
  await assert.rejects(
    scheduler.update({
      expectedUpdatedAt: created.updatedAt,
      id: created.id,
      spec: "120",
    }),
    (error) =>
      error instanceof BotScheduleRefusedError && error.code === "conflict",
  );
  await assert.rejects(
    scheduler.update({ id: created.id, spec: "2" }),
    (error) =>
      error instanceof BotScheduleInvalidError && error.code === "too-frequent",
  );
  await assert.rejects(
    scheduler.update({ id: "nope", prompt: "x" }),
    BotScheduleNotFoundError,
  );
});

test("one timer is armed however many changes race, and none after close", async () => {
  const { clock, start } = await setup();
  const scheduler = await start();
  await Promise.all([
    scheduler.create(hourly),
    scheduler.create({ ...hourly, prompt: "Two" }),
    scheduler.tick(),
  ]);
  assert.equal(clock.armed(), 1);
  scheduler.close();
  assert.equal(clock.armed(), 0);
  await scheduler.tick();
  assert.equal(clock.armed(), 0);
});

test("the timer waits for the earliest time, and never more than a minute", async () => {
  const { clock, start } = await setup();
  const scheduler = await start();
  assert.equal(clock.waiting(), BOT_SCHEDULER_RECHECK_MS);
  await scheduler.create({
    ...hourly,
    kind: "once",
    spec: "2026-12-01T10:00:20.000Z",
  });
  assert.equal(clock.waiting(), 20_000);
});

test("removing a Bot removes its schedules in the same write", async () => {
  const { catalog, start } = await setup();
  const scheduler = await start();
  await scheduler.create(hourly);
  await catalog.writeBot({ id: "b1", type: "remove" });
  assert.deepEqual(await catalog.listBotSchedules("b1"), []);
  assert.equal(await catalog.nextBotScheduleTime(), null);
});
