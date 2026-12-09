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
import { BOT_RUN_SKIP_REASONS } from "./bot-schedule-store.js";
import {
  BOT_SCHEDULER_RECHECK_MS,
  BotRunNotFoundError,
  BotScheduleInvalidError,
  BotScheduleNotFoundError,
  BotScheduleRefusedError,
  createBotScheduler,
} from "./bot-scheduler.js";
import { createHostCatalog } from "./catalog.js";
import { configureHostDataDirectory } from "./host-paths.js";
import { createInThreadStateWriter } from "./state-writes.js";

const MINUTE = 60_000;
let directory = null;
const schedulers = [];
afterEach(async () => {
  for (const scheduler of schedulers.splice(0)) scheduler.close();
  closePersistedStateDatabase();
  if (directory) await rm(directory, { force: true, recursive: true });
  directory = null;
});

const until = async (check) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail("Timed out waiting.");
};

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

const setup = async ({
  at = "2026-12-01T10:00:00.000Z",
  limits,
  keepRuns,
} = {}) => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-bot-scheduler-"));
  configureHostDataDirectory(path.join(directory, "data"));
  const events = [];
  const catalog = createHostCatalog({
    events: { publish: (event) => events.push(event) },
    getWriter: () => createInThreadStateWriter(),
  });
  const now = new Date(at).toISOString();
  await catalog.bots.writeBot({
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
    initialize: () => catalog.runs.mutateRunQueue({ type: "recover" }),
    dispatch: (chatId) => dispatched.push(chatId),
    control: async ({ action, chatId }) => {
      await catalog.runs.mutateRunQueue({ chatId, type: action });
      resumed.push(chatId);
    },
  };
  let ids = 0;
  const deletedCheckpoints = [];
  const start = async () => {
    const scheduler = createBotScheduler({
      catalog,
      clock,
      createId: () => `id-${++ids}`,
      deleteCheckpoints: async (input) => {
        deletedCheckpoints.push(input);
      },
      keepRuns,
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
  // A run's turn starting and ending, as the run scheduler records it.
  const settle = async (run, status, error) => {
    await catalog.runs.mutateRunQueue({ chatId: run.chat_id, type: "claim" });
    await catalog.runs.mutateRunQueue({
      chatId: run.chat_id,
      error,
      id: run.run_id,
      status,
      type: "status",
    });
  };
  const setRun = (runId, status) =>
    database()
      .prepare("UPDATE chat_runs SET status = ? WHERE id = ?")
      .run(status, runId);
  const botRuns = () =>
    database().prepare("SELECT * FROM bot_runs ORDER BY fired_at, id").all();
  const schedule = async (id) => catalog.bots.getBotSchedule(id);
  return {
    botRuns,
    catalog,
    chatRun,
    clock,
    database,
    deletedCheckpoints,
    directory,
    dispatched,
    events,
    resumed,
    schedule,
    setRun,
    settle,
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
    botId: "b1",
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
    (await catalog.bots.getBotSchedule(schedule.id)).nextRunAt,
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
    catalog.bots.writeBotSchedule({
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
  assert.equal((await catalog.runs.runQueue(queued.chat_id)).paused, false);
  const stopped = await catalog.runs.runQueue(interrupted.chat_id);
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
  const [due] = await catalog.bots.dueBotSchedules(
    new Date(clock.now()).toISOString(),
  );
  const { schedule: disabled } = await scheduler.update({
    enabled: false,
    id: schedule.id,
  });
  assert.equal(disabled.nextRunAt, null);
  const result = await catalog.bots.writeBotSchedule({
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
  await catalog.bots.writeBot({ id: "b1", type: "remove" });
  assert.deepEqual(await catalog.bots.listBotSchedules("b1"), []);
  assert.equal(await catalog.bots.nextBotScheduleTime(), null);
});

test("a failed run leaves other chats and the next run alone, and keeps its outcome", async () => {
  const { botRuns, catalog, clock, settle, start } = await setup();
  const scheduler = await start();
  await scheduler.create(hourly);
  clock.advance(60 * MINUTE);
  await scheduler.tick();
  const [failed] = botRuns();
  await settle(failed, "failed", "Provider exited.");
  // A failed run waits for review in its own chat.
  assert.equal((await catalog.runs.runQueue(failed.chat_id)).paused, true);

  clock.advance(60 * MINUTE);
  await scheduler.tick();
  const [, next] = botRuns();
  assert.equal(next.status, "queued");
  assert.notEqual(next.chat_id, failed.chat_id);
  assert.equal((await catalog.runs.runQueue(next.chat_id)).paused, false);
  const home = await catalog.runs.runQueue("home");
  assert.equal(home.paused, false);
  assert.deepEqual(home.runs, []);

  // A follow-up in the failed run's chat dismisses its Chat run; History
  // still says how the run went.
  await catalog.runs.mutateRunQueue({
    chatId: failed.chat_id,
    id: "follow-up",
    request: { message: { id: "m", parts: [], role: "user" } },
    type: "enqueue",
  });
  const { runs } = await scheduler.runs({ botId: "b1" });
  assert.deepEqual(
    runs.map((run) => [run.status, run.reason]),
    [
      ["queued", null],
      ["failed", "Provider exited."],
    ],
  );
  assert.ok(runs[1].finishedAt);
});

test("a run's history says what it was asked and when it ended", async () => {
  const { catalog, clock, settle, start } = await setup();
  const scheduler = await start();
  await scheduler.create(hourly);
  clock.advance(60 * MINUTE);
  await scheduler.tick();
  let [run] = (await scheduler.runs({ botId: "b1" })).runs;
  assert.equal(run.title, "Check the news");
  assert.equal(run.finishedAt, null);
  await settle({ chat_id: run.chatId, run_id: run.runId }, "completed");
  [run] = (await scheduler.runs({ botId: "b1" })).runs;
  assert.equal(run.status, "completed");
  assert.ok(run.finishedAt);
  assert.ok(await catalog.getChat(run.chatId));
});

test("old runs go with their chats and checkpoints; pinned, recent, live and continued ones stay", async () => {
  const {
    botRuns,
    catalog,
    clock,
    database,
    deletedCheckpoints,
    events,
    setRun,
    start,
  } = await setup({ keepRuns: 1 });
  const scheduler = await start();
  await scheduler.create(hourly);
  const fireNext = async () => {
    clock.advance(60 * MINUTE);
    await scheduler.tick();
    const run = botRuns().at(-1);
    if (run.run_id) setRun(run.run_id, "completed");
    return run;
  };
  const chatOf = (run) => catalog.getChat(run.chat_id);

  const pinned = await fireNext(); // 11:00
  await scheduler.pin({ id: pinned.id, pinned: true });
  const continued = await fireNext(); // 12:00
  // Someone went on in this run chat after its run.
  await catalog.runs.mutateRunQueue({
    chatId: continued.chat_id,
    id: "follow-up",
    request: { message: { id: "m", parts: [], role: "user" } },
    type: "enqueue",
  });
  setRun("follow-up", "completed");
  const plain = await fireNext(); // 13:00
  const busy = await fireNext(); // 14:00
  events.length = 0;
  await fireNext(); // 15:00: what is past the newest and over an hour old goes
  await scheduler.cleaned();
  assert.equal(await chatOf(plain), null);
  assert.equal(
    database()
      .prepare("SELECT COUNT(*) AS count FROM chat_runs WHERE chat_id = ?")
      .get(plain.chat_id).count,
    0,
  );
  assert.deepEqual(
    deletedCheckpoints.map((item) => item.chatId),
    [plain.chat_id],
  );
  assert.ok(deletedCheckpoints[0].projectPath.endsWith("home"));
  assert.ok(
    events.some(
      (event) =>
        event.kind === "changes" &&
        event.removedChatIds.includes(plain.chat_id),
    ),
  );
  assert.ok(await chatOf(pinned));
  assert.ok(await chatOf(continued));
  // Within the hour: the limits count it.
  assert.ok(await chatOf(busy));

  // A run going is never removed (the schedule's next time is skipped).
  setRun(busy.run_id, "running");
  clock.advance(60 * MINUTE);
  await scheduler.tick(); // 16:00
  assert.equal(botRuns().at(-1).status, "skipped");
  assert.ok(await chatOf(busy));

  // Unpinned, and once it ended, they go at the next run like any other.
  await scheduler.pin({ id: pinned.id, pinned: false });
  setRun(busy.run_id, "completed");
  await fireNext(); // 17:00
  assert.equal(await chatOf(pinned), null);
  assert.equal(await chatOf(busy), null);
  assert.ok(await chatOf(continued));
  await assert.rejects(
    scheduler.pin({ id: "nope", pinned: true }),
    BotRunNotFoundError,
  );
});

test("a run chat pinned in the chat list, or with a delegated task still going, is kept; each schedule keeps its own", async () => {
  const { botRuns, catalog, clock, database, setRun, start } = await setup({
    keepRuns: 1,
  });
  const scheduler = await start();
  const { schedule: first } = await scheduler.create(hourly);
  const { schedule: second } = await scheduler.create({
    ...hourly,
    prompt: "Second",
  });
  const fireBoth = async () => {
    clock.advance(60 * MINUTE);
    await scheduler.tick();
    const fired = botRuns().slice(-2);
    for (const run of fired) setRun(run.run_id, "completed");
    return Object.fromEntries(fired.map((run) => [run.schedule_id, run]));
  };
  const chatOf = (run) => catalog.getChat(run.chat_id);
  const old = await fireBoth(); // 11:00
  const parent = await fireBoth(); // 12:00
  // Pinned in the chat list.
  const pinnedChat = await catalog.getChat(old[first.id].chat_id);
  await catalog.applyChanges({ chats: [{ ...pinnedChat, pinned: true }] });
  // The second schedule's 12:00 run delegated a task that is still queued.
  await catalog.applyChanges({
    chats: [{ id: "child", projectId: "p1", title: "Child" }],
  });
  await catalog.runs.mutateRunQueue({
    chatId: "child",
    id: "child-run",
    request: { message: { id: "cm", parts: [], role: "user" } },
    type: "enqueue",
  });
  database()
    .prepare(
      "INSERT INTO delegated_tasks (id, parent_chat_id, parent_run_id, child_chat_id) VALUES (?, ?, ?, ?)",
    )
    .run("task", parent[second.id].chat_id, parent[second.id].run_id, "child");

  await fireBoth(); // 13:00
  await fireBoth(); // 14:00: 11:00 and 12:00 of each are past the newest
  assert.ok(await chatOf(old[first.id]));
  assert.equal(await chatOf(old[second.id]), null);
  assert.equal(await chatOf(parent[first.id]), null);
  assert.ok(await chatOf(parent[second.id]));
  assert.ok(await catalog.getChat("child"));

  // Once the task is done, the run goes with its task's chat.
  setRun("child-run", "completed");
  await fireBoth(); // 15:00
  assert.equal(await chatOf(parent[second.id]), null);
  assert.equal(await catalog.getChat("child"), null);
  const kept = botRuns().map((run) => run.schedule_id);
  assert.equal(kept.filter((id) => id === first.id).length, 3);
  assert.equal(kept.filter((id) => id === second.id).length, 2);
});

test("a host with a schedule that will run says so, and the summary counts it", async () => {
  const { start } = await setup();
  const scheduler = await start();
  assert.equal(scheduler.hasUpcoming(), false);
  assert.deepEqual(await scheduler.summary(), { enabled: 0, nextRunAt: null });

  const { schedule } = await scheduler.create(hourly);
  await scheduler.tick();
  assert.equal(scheduler.hasUpcoming(), true);
  assert.deepEqual(await scheduler.summary(), {
    enabled: 1,
    nextRunAt: schedule.nextRunAt,
  });

  await scheduler.update({
    enabled: false,
    expectedUpdatedAt: schedule.updatedAt,
    id: schedule.id,
  });
  await scheduler.tick();
  assert.equal(scheduler.hasUpcoming(), false);
  assert.deepEqual(await scheduler.summary(), { enabled: 0, nextRunAt: null });

  // A closed scheduler keeps nothing up.
  await scheduler.update({ enabled: true, id: schedule.id });
  await scheduler.tick();
  assert.equal(scheduler.hasUpcoming(), true);
  scheduler.close();
  assert.equal(scheduler.hasUpcoming(), false);
});

test("an older look at the schedules that answers last never overrides a newer one", async () => {
  const { catalog, clock } = await setup();
  const reads = [];
  const scheduler = createBotScheduler({
    catalog: {
      ...catalog,
      bots: {
        ...catalog.bots,
        nextBotScheduleTime: () => {
          const read = Promise.withResolvers();
          reads.push(read);
          return read.promise;
        },
      },
    },
    clock,
    runs: {
      control: async () => {},
      dispatch: () => {},
      initialize: async () => {},
    },
  });
  schedulers.push(scheduler);
  const older = scheduler.tick();
  await until(() => reads.length === 1);
  const newer = scheduler.create(hourly);
  await until(() => reads.length === 2);
  reads[1].resolve("2026-12-01T11:00:00.000Z");
  await newer;
  assert.equal(scheduler.hasUpcoming(), true);
  // Read before the schedule was made, answered after.
  reads[0].resolve(null);
  await older;
  assert.equal(scheduler.hasUpcoming(), true);
  assert.equal(clock.armed(), 1);
});
