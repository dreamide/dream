// A Bot's tools over a real host database: they come only with a Bot's
// turn, work on that Bot alone, change only schedules it made, give readable
// refusals, and die with the turn.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DELEGATION_TOOL_NAMES } from "@dream/protocol/agent-turn-contract.js";
import { afterEach, test } from "vitest";
import { BOT_NOTIFICATIONS_PER_HOUR } from "../../host/bot-notification-store.js";
import { createBotScheduler } from "../../host/bot-scheduler.js";
import { createHostCatalog } from "../../host/catalog.js";
import { configureHostDataDirectory } from "../../host/host-paths.js";
import { createInThreadStateWriter } from "../../host/state-writes.js";
import { closePersistedStateDatabase } from "../../persisted-state.js";
import {
  BOT_MADE_SCHEDULES_MAX,
  BOT_TOOL_NAMES,
  BOT_TURN_NOTIFICATIONS_MAX,
  createBotTools,
} from "./bot-tools.js";
import { createDelegationService } from "./delegation.js";
import { createRunScheduler } from "./run-scheduler.js";
import { createTurnRegistry } from "./turn-registry.js";

let directory = null;
const closers = [];
afterEach(async () => {
  for (const close of closers.splice(0)) close();
  closePersistedStateDatabase();
  if (directory) await rm(directory, { force: true, recursive: true });
  directory = null;
});

const AT = "2026-12-01T10:00:00.000Z";

const setup = async ({ wrapCatalog = (catalog) => catalog } = {}) => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-bot-tools-"));
  configureHostDataDirectory(path.join(directory, "data"));
  const catalog = createHostCatalog({
    events: { publish: () => {} },
    getWriter: () => createInThreadStateWriter(),
  });
  const now = new Date(AT).toISOString();
  for (const id of ["b1", "b2"]) {
    const botPath = path.join(directory, id);
    await mkdir(path.join(botPath, "memory"), { recursive: true });
    await writeFile(path.join(botPath, "memory", "MEMORY.md"), "# Memory\n");
    await catalog.bots.writeBot({
      bot: {
        id,
        mcpServers: [],
        model: "m",
        name: id,
        permissionLimit: id === "b1" ? "full-access" : "ask",
        provider: "anthropic",
      },
      chat: {
        createdAt: now,
        id: `${id}-home`,
        projectId: `${id}-p`,
        title: id,
      },
      project: {
        id: `${id}-p`,
        name: id,
        path: botPath,
        standalone: { botId: id, createdAt: now, kind: "bot" },
      },
      type: "create",
    });
  }
  const clock = {
    clearTimeout: () => {},
    now: () => Date.parse(AT),
    setTimeout: () => 0,
  };
  let ids = 0;
  const schedules = createBotScheduler({
    catalog,
    clock,
    createId: () => `id-${++ids}`,
    runs: {
      control: async () => {},
      dispatch: () => {},
      initialize: async () => {},
    },
  });
  closers.push(() => schedules.close());
  const delegation = createDelegationService({
    botTools: createBotTools({
      catalog: wrapCatalog(catalog),
      schedules,
      timezone: () => "Europe/Paris",
    }),
    catalog,
    providers: {
      get: (id) => ({ checkReady: async () => null, id, mcp: true }),
      list: () => [],
    },
    scheduler: { cancelTask: async () => {}, dispatch: () => {} },
  });
  delegation.setEndpoint("http://localhost");
  /** A turn of a `botId` chat, with its scope. */
  const turn = async (
    botId,
    { permissionMode = "full-access", chatId, botRun } = {},
  ) => {
    const controller = new AbortController();
    const bot = botId ? await catalog.bots.getBot(botId) : null;
    const scope = delegation.open(
      {
        chatId: chatId ?? (botId ? `${botId}-home` : "plain"),
        id: `run-${botId}`,
        request: {
          permissionMode,
          provider: "anthropic",
          ...(botRun ? { botRun } : {}),
        },
      },
      controller.signal,
      { bot },
    );
    const call = async (name, args = {}) => {
      const response = await scope.tools[name].handler(args);
      const value = JSON.parse(response.content[0].text);
      return response.isError ? { error: value.error } : value;
    };
    return { call, controller, scope };
  };
  return { catalog, delegation, schedules, turn };
};

const hourly = { kind: "interval", prompt: "Check the inbox", spec: "60" };

test("a Bot's turn has the Bot's tools besides delegation; an ordinary turn does not", async () => {
  const { turn } = await setup();
  const { scope } = await turn("b1");
  assert.deepEqual(
    Object.keys(scope.tools).sort(),
    [...DELEGATION_TOOL_NAMES, ...BOT_TOOL_NAMES].sort(),
  );
  const plain = await turn(null);
  assert.deepEqual(
    Object.keys(plain.scope.tools).sort(),
    [...DELEGATION_TOOL_NAMES].sort(),
  );
});

test("a Bot makes, lists, changes and cancels its own schedules", async () => {
  const { catalog, turn } = await setup();
  const { call } = await turn("b1");
  const { schedule } = await call("schedule_create", hourly);
  assert.equal(schedule.createdBy, "bot");
  assert.equal(schedule.timezone, "Europe/Paris");
  assert.ok(schedule.nextRunAt);
  assert.equal((await catalog.bots.getBotSchedule(schedule.id)).botId, "b1");

  const listed = await call("schedule_list");
  assert.deepEqual(
    listed.schedules.map((item) => item.id),
    [schedule.id],
  );

  const changed = await call("schedule_update", {
    id: schedule.id,
    prompt: "Check the inbox and the calendar",
  });
  assert.equal(changed.schedule.prompt, "Check the inbox and the calendar");
  assert.equal(changed.schedule.spec, "60");
  const off = await call("schedule_update", {
    enabled: false,
    id: schedule.id,
  });
  assert.equal(off.schedule.enabled, false);
  assert.equal(off.schedule.nextRunAt, null);

  assert.deepEqual(await call("schedule_cancel", { id: schedule.id }), {
    cancelled: schedule.id,
  });
  assert.equal(await catalog.bots.getBotSchedule(schedule.id), null);
});

test("what cannot be saved comes back as a sentence the agent can act on", async () => {
  const { turn } = await setup();
  const { call } = await turn("b1");
  assert.match(
    (await call("schedule_create", { ...hourly, spec: "1" })).error,
    /at most once every 5 minutes/,
  );
  assert.match(
    (
      await call("schedule_create", {
        ...hourly,
        kind: "once",
        spec: "2020-01-01T00:00:00Z",
      })
    ).error,
    /must be in the future/,
  );
  assert.match(
    (await call("schedule_create", { ...hourly, timezone: "Mars/Olympus" }))
      .error,
    /IANA name/,
  );
  // A malformed call is refused before anything is written.
  assert.ok((await call("schedule_create", { kind: "hourly" })).error);
});

test("a Bot may have only so many enabled schedules of its own", async () => {
  const { turn } = await setup();
  const { call } = await turn("b1");
  for (let index = 0; index < BOT_MADE_SCHEDULES_MAX; index += 1) {
    assert.ok((await call("schedule_create", hourly)).schedule);
  }
  assert.match(
    (await call("schedule_create", hourly)).error,
    /the most you may have/,
  );
  // Turning one off makes room; turning it back on is counted again.
  const [first] = (await call("schedule_list")).schedules;
  await call("schedule_update", { enabled: false, id: first.id });
  const another = await call("schedule_create", hourly);
  assert.ok(another.schedule);
  assert.match(
    (await call("schedule_update", { enabled: true, id: first.id })).error,
    /the most you may have/,
  );
});

test("the user's schedules are listed but not the Bot's to change, and another Bot's are not there", async () => {
  const { schedules, turn } = await setup();
  const { schedule: users } = await schedules.create({
    ...hourly,
    botId: "b1",
    timezone: "UTC",
  });
  const { schedule: others } = await schedules.create({
    ...hourly,
    botId: "b2",
    createdBy: "bot",
    timezone: "UTC",
  });
  const { call } = await turn("b1");
  const listed = await call("schedule_list");
  assert.deepEqual(
    listed.schedules.map((item) => [item.id, item.createdBy]),
    [[users.id, "user"]],
  );
  assert.match(
    (await call("schedule_update", { id: users.id, prompt: "Other" })).error,
    /set up by the user/,
  );
  assert.match(
    (await call("schedule_cancel", { id: users.id })).error,
    /set up by the user/,
  );
  for (const name of ["schedule_update", "schedule_cancel"]) {
    assert.equal(
      (await call(name, { id: others.id, prompt: "Mine now" })).error,
      "Schedule not found.",
    );
  }
});

test("recent runs say what each run of this Bot did, newest first, and nothing of another Bot's", async () => {
  const { catalog, schedules, turn } = await setup();
  const { schedule } = await schedules.create({
    ...hourly,
    botId: "b1",
    timezone: "UTC",
  });
  const { chatId } = await schedules.runNow({ id: schedule.id });
  await catalog.saveTranscript(chatId, [
    {
      id: "a",
      parts: [{ text: "Three new messages.", type: "text" }],
      role: "assistant",
    },
  ]);
  const { schedule: theirs } = await schedules.create({
    ...hourly,
    botId: "b2",
    timezone: "UTC",
  });
  await schedules.runNow({ id: theirs.id });

  const { call } = await turn("b1");
  const { runs } = await call("recent_runs", {});
  assert.equal(runs.length, 1);
  assert.equal(runs[0].scheduleId, schedule.id);
  assert.equal(runs[0].answer, "Three new messages.");
  assert.equal(runs[0].truncated, false);
});

test("a turn that has ended has no tools: neither its handlers nor its MCP endpoint answer", async () => {
  const { delegation, turn } = await setup();
  const { call, controller, scope } = await turn("b1");
  const token = scope.mcpServers[0].headers.Authorization;
  const listTools = () =>
    delegation.handle(
      new Request("http://localhost/api/mcp/orchestration", {
        body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
        headers: {
          Accept: "application/json, text/event-stream",
          Authorization: token,
          "content-type": "application/json",
        },
        method: "POST",
      }),
    );
  const listed = await listTools();
  assert.equal(listed.status, 200);
  const text = await listed.text();
  for (const name of BOT_TOOL_NAMES) assert.match(text, new RegExp(name));

  controller.abort();
  assert.equal((await listTools()).status, 401);
  assert.match(
    (await call("schedule_create", hourly)).error,
    /no longer active/,
  );
  assert.match((await call("recent_runs", {})).error, /no longer active/);
});

test("a run the scheduler starts in a Bot's chat gets the Bot's tools; one in an ordinary chat does not", async () => {
  const { catalog, schedules } = await setup();
  await catalog.applyChanges({
    chats: [{ id: "plain", projectId: "plain-p", title: "Plain" }],
    projects: [{ id: "plain-p", name: "Plain", path: directory }],
  });
  const seen = new Map();
  const scheduler = createRunScheduler({
    catalog,
    execute: async (data, { orchestration }) => {
      seen.set(data.chatId, Object.keys(orchestration?.tools ?? {}).sort());
      return new Response("data: [DONE]\n\n");
    },
    turns: createTurnRegistry(),
  });
  closers.push(() => scheduler.close());
  scheduler.setDelegation(
    createDelegationService({
      botTools: createBotTools({ catalog, schedules }),
      catalog,
      providers: {
        get: (id) => ({ checkReady: async () => null, id, mcp: true }),
        list: () => [],
      },
      scheduler,
    }),
  );
  const submit = (chatId) =>
    scheduler.submit({
      chatId,
      message: {
        id: `m-${chatId}`,
        parts: [{ text: "Go", type: "text" }],
        role: "user",
      },
      model: "m",
      provider: "anthropic",
      requestId: `r-${chatId}`,
    });
  await submit("b1-home");
  await submit("plain");
  for (let attempt = 0; attempt < 200 && seen.size < 2; attempt += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(
    seen.get("b1-home"),
    [...DELEGATION_TOOL_NAMES, ...BOT_TOOL_NAMES].sort(),
  );
  assert.deepEqual(seen.get("plain"), [...DELEGATION_TOOL_NAMES].sort());
});

test("two schedules made at once cannot both pass the cap", async () => {
  const { turn } = await setup();
  const { call } = await turn("b1");
  for (let index = 1; index < BOT_MADE_SCHEDULES_MAX; index += 1) {
    assert.ok((await call("schedule_create", hourly)).schedule);
  }
  const results = await Promise.all([
    call("schedule_create", hourly),
    call("schedule_create", hourly),
  ]);
  assert.equal(results.filter((result) => result.schedule).length, 1);
  assert.match(
    results.find((result) => result.error).error,
    /the most you may have/,
  );
});

test("a schedule a Bot makes runs with no more permission than the turn that made or changed it", async () => {
  const { catalog, schedules, turn } = await setup();
  // b1 may have full access; this turn asked for less.
  const restricted = await turn("b1", { permissionMode: "ask" });
  const { schedule } = await restricted.call("schedule_create", hourly);
  assert.equal(schedule.permissionCeiling, "ask");
  const { chatId } = await schedules.runNow({ id: schedule.id });
  assert.equal((await catalog.getChat(chatId)).permissionMode, "ask");

  // A turn with more cannot raise it by changing the schedule.
  const full = await turn("b1");
  const changed = await full.call("schedule_update", {
    id: schedule.id,
    prompt: "Do more",
  });
  assert.equal(changed.schedule.permissionCeiling, "ask");

  // One made at the Bot's limit runs at it.
  const { schedule: unrestricted } = await full.call("schedule_create", hourly);
  assert.equal(unrestricted.permissionCeiling, "full-access");
  // Within the Bot's limit, whatever the turn asked for.
  const b2 = await turn("b2");
  const { schedule: capped } = await b2.call("schedule_create", hourly);
  assert.equal(capped.permissionCeiling, "ask");
});

test("a change a turn started before it ended is not written", async () => {
  const held = Promise.withResolvers();
  const reading = Promise.withResolvers();
  const { catalog, schedules, turn } = await setup({
    wrapCatalog: (catalog) => ({
      ...catalog,
      bots: {
        ...catalog.bots,
        getBotSchedule: async (id) => {
          reading.resolve();
          await held.promise;
          return catalog.bots.getBotSchedule(id);
        },
      },
    }),
  });
  const { schedule } = await schedules.create({
    ...hourly,
    botId: "b1",
    createdBy: "bot",
    timezone: "UTC",
  });
  const { call, controller } = await turn("b1");
  const change = call("schedule_update", { id: schedule.id, prompt: "Late" });
  await reading.promise;
  controller.abort();
  held.resolve();
  assert.match((await change).error, /no longer active/);
  assert.equal(
    (await catalog.bots.getBotSchedule(schedule.id)).prompt,
    hourly.prompt,
  );
});

test("a run chat moved out of the Bot's project is no longer read by its runs", async () => {
  const { catalog, schedules, turn } = await setup();
  const { schedule } = await schedules.create({
    ...hourly,
    botId: "b1",
    timezone: "UTC",
  });
  const { chatId } = await schedules.runNow({ id: schedule.id });
  await catalog.saveTranscript(chatId, [
    { id: "a", parts: [{ text: "Private.", type: "text" }], role: "assistant" },
  ]);
  await catalog.applyChanges({
    chats: [{ ...(await catalog.getChat(chatId)), projectId: "b2-p" }],
  });
  const { call } = await turn("b1");
  const [run] = (await call("recent_runs", {})).runs;
  assert.equal(run.answer, "");
  assert.equal(run.title, null);
});

test("a run's tools die as its turn ends, before its end is recorded", async () => {
  const { catalog, schedules } = await setup();
  const held = Promise.withResolvers();
  const recording = Promise.withResolvers();
  let scope = null;
  const scheduler = createRunScheduler({
    catalog: {
      ...catalog,
      runs: {
        ...catalog.runs,
        mutateRunQueue: async (operation) => {
          if (operation.type === "status" && operation.status === "completed") {
            recording.resolve();
            await held.promise;
          }
          return catalog.runs.mutateRunQueue(operation);
        },
      },
    },
    execute: async (_data, { orchestration }) => {
      scope = orchestration;
      return new Response("data: [DONE]\n\n");
    },
    turns: createTurnRegistry(),
  });
  closers.push(() => scheduler.close());
  scheduler.setDelegation(
    createDelegationService({
      botTools: createBotTools({ catalog, schedules }),
      catalog,
      providers: {
        get: (id) => ({ checkReady: async () => null, id, mcp: true }),
        list: () => [],
      },
      scheduler,
    }),
  );
  await scheduler.submit({
    chatId: "b1-home",
    message: { id: "m", parts: [{ text: "Go", type: "text" }], role: "user" },
    model: "m",
    provider: "anthropic",
    requestId: "r",
  });
  await recording.promise;
  try {
    const response = await scope.tools.schedule_create.handler(hourly);
    assert.equal(response.isError, true);
    assert.match(response.content[0].text, /no longer active/);
  } finally {
    held.resolve();
  }
});

test("a Bot's message reaches its own inbox, with the run and chat it came from", async () => {
  const { catalog, schedules, turn } = await setup();
  const { schedule } = await schedules.create({
    ...hourly,
    botId: "b1",
    timezone: "UTC",
  });
  const { chatId, run } = await schedules.runNow({ id: schedule.id });
  const { call } = await turn("b1", {
    botRun: { botId: "b1", botRunId: run.id, scheduleId: schedule.id },
    chatId,
  });
  const { sent } = await call("notify_user", {
    body: "The build broke on main.",
    title: "Build broken",
    urgency: "high",
  });
  const [notification] = await catalog.bots.listBotNotifications("b1");
  assert.equal(notification.id, sent);
  assert.equal(notification.kind, "message");
  assert.equal(notification.runId, run.id);
  assert.equal(notification.chatId, chatId);
  assert.equal(notification.urgency, "high");
  assert.deepEqual(await catalog.bots.listBotNotifications("b2"), []);

  // From an ordinary user chat: no run, the chat it was said in.
  const home = await turn("b1");
  await home.call("notify_user", { title: "Hello" });
  const [latest] = await catalog.bots.listBotNotifications("b1");
  assert.equal(latest.runId, null);
  assert.equal(latest.chatId, "b1-home");
  assert.equal(latest.urgency, "normal");
});

test("a turn may send only so many messages, and the Bot only so many an hour", async () => {
  const { catalog, turn } = await setup();
  const { call } = await turn("b1");
  for (let index = 0; index < BOT_TURN_NOTIFICATIONS_MAX; index += 1)
    assert.ok((await call("notify_user", { title: `n${index}` })).sent);
  assert.match(
    (await call("notify_user", { title: "more" })).error,
    /this turn/,
  );
  for (
    let index = BOT_TURN_NOTIFICATIONS_MAX;
    index < BOT_NOTIFICATIONS_PER_HOUR;
    index += 1
  )
    await catalog.bots.writeBotNotifications({
      botId: "b1",
      title: `n${index}`,
      type: "create",
    });
  const next = await turn("b1");
  assert.match(
    (await next.call("notify_user", { title: "again" })).error,
    /last hour/,
  );
  assert.equal(
    (await catalog.bots.listBotNotifications("b1")).length,
    BOT_NOTIFICATIONS_PER_HOUR,
  );
});

test("an ended turn sends nothing", async () => {
  const { catalog, turn } = await setup();
  const { call, controller } = await turn("b1");
  controller.abort();
  assert.ok((await call("notify_user", { title: "late" })).error);
  assert.deepEqual(await catalog.bots.listBotNotifications("b1"), []);
});

test("messages sent at once share the turn's cap", async () => {
  const { catalog, turn } = await setup();
  const { call } = await turn("b1");
  const results = await Promise.all(
    [0, 1, 2, 3, 4].map((index) => call("notify_user", { title: `n${index}` })),
  );
  assert.equal(
    results.filter((result) => result.sent).length,
    BOT_TURN_NOTIFICATIONS_MAX,
  );
  assert.equal(
    (await catalog.bots.listBotNotifications("b1")).length,
    BOT_TURN_NOTIFICATIONS_MAX,
  );
});

test("a Bot reads, writes, lists and deletes its own memory topics without touching another Bot's", async () => {
  const { turn } = await setup();
  const b1 = await turn("b1");
  const b2 = await turn("b2");

  const written = await b1.call("memory_write", {
    content: "# Preferences\n\n- Prefers TypeScript\n",
    summary: "Coding preferences.",
    topic: "preferences",
  });
  assert.deepEqual(written, {
    path: "memory/preferences.md",
    summary: "Coding preferences.",
    topic: "preferences",
  });

  // Concurrent writes in one turn preserve both entries in MEMORY.md.
  const concurrent = await Promise.all([
    b1.call("memory_write", {
      content: "Project Alpha notes",
      summary: "Alpha project",
      topic: "projects/alpha",
    }),
    b1.call("memory_write", {
      content: "Project Beta notes",
      summary: "Beta project",
      topic: "projects/beta",
    }),
  ]);
  assert.equal(concurrent.filter((result) => result.topic).length, 2);

  const listed = await b1.call("memory_list");
  assert.deepEqual(listed.topics, [
    "preferences",
    "projects/alpha",
    "projects/beta",
  ]);
  assert.match(listed.index, /projects\/alpha\.md\): Alpha project/);
  assert.match(listed.index, /projects\/beta\.md\): Beta project/);

  const read = await b1.call("memory_read", { topic: "preferences" });
  assert.equal(read.content, "# Preferences\n\n- Prefers TypeScript\n");

  // Another Bot sees none of b1's memory.
  assert.deepEqual((await b2.call("memory_list")).topics, []);
  assert.match(
    (await b2.call("memory_read", { topic: "preferences" })).error,
    /not found/i,
  );

  assert.deepEqual(
    await b1.call("memory_delete", { topic: "projects/alpha" }),
    {
      deleted: "projects/alpha",
    },
  );
  assert.deepEqual((await b1.call("memory_list")).topics, [
    "preferences",
    "projects/beta",
  ]);
  assert.doesNotMatch(
    await readFile(path.join(directory, "b1", "memory", "MEMORY.md"), "utf8"),
    /alpha/,
  );

  // Reserved and invalid topics return readable errors.
  assert.match(
    (
      await b1.call("memory_write", {
        content: "nope",
        summary: "nope",
        topic: "MEMORY.md",
      })
    ).error,
    /maintained automatically/,
  );
  assert.match(
    (
      await b1.call("memory_write", {
        content: "nope",
        summary: "nope",
        topic: "../AGENTS",
      })
    ).error,
    /Invalid topic/,
  );

  // Ended turn writes nothing.
  b1.controller.abort();
  assert.match(
    (
      await b1.call("memory_write", {
        content: "late",
        summary: "late",
        topic: "late",
      })
    ).error,
    /no longer active/,
  );
});
