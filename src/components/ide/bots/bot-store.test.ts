// Unified Bot store: Bot catalog per Host (stale-listing safe), schedule/inbox
// invalidation versions, atomic `forgetHost`, and referential stability.
import assert from "node:assert/strict";
import { expect, test } from "vitest";
import type { BotRecord } from "@/types/ide";
import { botSchedulesVersionOf, createBotStore } from "./bot-store";

const bot = (id: string, createdAt: string, extra = {}): BotRecord => ({
  avatar: {},
  createdAt,
  id,
  mcpServers: [],
  model: "gpt-5",
  modelSpeed: "standard",
  name: id,
  permissionLimit: "auto-accept-edits",
  projectId: `${id}-project`,
  provider: "openai",
  reasoningEffort: null,
  updatedAt: createdAt,
  ...extra,
});

test("a Host's listing replaces its Bots and leaves other Hosts' alone", () => {
  const bots = createBotStore();
  bots.replaceHost("local", [
    bot("b", "2026-12-02T00:00:02.000Z"),
    bot("a", "2026-12-02T00:00:01.000Z"),
  ]);
  bots.replaceHost("devbox", [bot("c", "2026-12-02T00:00:00.000Z")]);
  assert.deepEqual(
    bots.all().map((item) => [item.id, item.hostId]),
    [
      ["c", "devbox"],
      ["a", "local"],
      ["b", "local"],
    ],
  );

  bots.replaceHost("local", [bot("a", "2026-12-02T00:00:01.000Z")]);
  assert.deepEqual(
    bots.all().map((item) => item.id),
    ["c", "a"],
  );
  // A listing that is not a list (an older Host) changes nothing.
  bots.replaceHost("devbox", undefined);
  assert.equal(bots.byProject("c-project")?.hostId, "devbox");
});

test("a bots event upserts and removes, ignoring malformed rows", () => {
  const bots = createBotStore();
  bots.replaceHost("local", [bot("a", "2026-12-02T00:00:01.000Z")]);
  const before = bots.store.getState();

  bots.apply("local", { bots: [{ id: "broken" }] });
  assert.equal(bots.store.getState(), before, "nothing valid, no change");

  bots.apply("local", {
    bots: [
      bot("a", "2026-12-02T00:00:01.000Z", { name: "Ann" }),
      bot("b", "2026-12-02T00:00:02.000Z", { avatar: null }),
    ],
  });
  assert.equal(bots.byProject("a-project")?.name, "Ann");
  assert.deepEqual(bots.byProject("b-project")?.avatar, {});

  bots.apply("local", { removedBotIds: ["a"] });
  assert.deepEqual(
    bots.all().map((item) => item.id),
    ["b"],
  );
});

test("forgetting a Host drops its Bots", () => {
  const bots = createBotStore();
  bots.replaceHost("devbox", [bot("c", "2026-12-02T00:00:00.000Z")]);
  bots.forgetHost("devbox");
  bots.forgetHost("never-known");
  assert.deepEqual(bots.all(), []);
  assert.equal(bots.byProject("c-project"), null);
});

test("a listing older than an event neither revives a removed Bot nor undoes a rename", () => {
  const bots = createBotStore();
  const created = "2026-12-02T00:00:00.000Z";
  bots.replaceHost("local", [bot("a", created), bot("b", created)]);
  const staleListing = [bot("a", created), bot("b", created)];

  bots.apply("local", {
    bots: [
      bot("a", created, { name: "Ann", updatedAt: "2026-12-02T01:00:00.000Z" }),
    ],
    removedBotIds: ["b"],
  });
  // An event adds a Bot the stale listing has not heard of.
  bots.apply("local", { bots: [bot("c", "2026-12-02T02:00:00.000Z")] });
  bots.replaceHost("local", staleListing);

  assert.deepEqual(
    bots.all().map((item) => [item.id, item.name]),
    [
      ["a", "Ann"],
      ["c", "c"],
    ],
  );

  // The next listing is the Host's word again: a Bot missing from it goes.
  bots.replaceHost("local", [
    bot("a", created, { name: "Ann", updatedAt: "2026-12-02T01:00:00.000Z" }),
  ]);
  assert.deepEqual(
    bots.all().map((item) => item.id),
    ["a"],
  );
});

test("an event older than the held Bot is ignored", () => {
  const bots = createBotStore();
  bots.replaceHost("local", [
    bot("a", "2026-12-02T00:00:00.000Z", {
      name: "New",
      updatedAt: "2026-12-02T02:00:00.000Z",
    }),
  ]);
  bots.apply("local", {
    bots: [
      bot("a", "2026-12-02T00:00:00.000Z", {
        name: "Old",
        updatedAt: "2026-12-02T01:00:00.000Z",
      }),
    ],
  });
  assert.equal(bots.byProject("a-project")?.name, "New");
});

test("rows without timestamps are refused", () => {
  const bots = createBotStore();
  const { createdAt: _createdAt, ...noCreatedAt } = bot(
    "x",
    "2026-12-02T00:00:00.000Z",
  );
  bots.replaceHost("local", [
    noCreatedAt,
    { ...bot("y", "2026-12-02T00:00:00.000Z"), updatedAt: 5 },
    bot("a", "2026-12-02T00:00:00.000Z"),
  ]);
  assert.deepEqual(
    bots.all().map((item) => item.id),
    ["a"],
  );
});

test("a Bot's schedule change re-reads that Bot alone", () => {
  const bots = createBotStore();
  const version = (hostId: string, botId: string) =>
    botSchedulesVersionOf(bots.store.getState(), hostId, botId);
  const before = { a: version("h1", "a"), b: version("h1", "b") };
  bots.schedulesChanged("h1", "a");
  expect(version("h1", "a")).not.toBe(before.a);
  expect(version("h1", "b")).toBe(before.b);
});

test("a host reset re-reads every Bot of that Host, one never changed included, and no other Host's", () => {
  const bots = createBotStore();
  const version = (hostId: string, botId: string) =>
    botSchedulesVersionOf(bots.store.getState(), hostId, botId);
  bots.schedulesChanged("h1", "a");
  const before = {
    h1a: version("h1", "a"),
    h1open: version("h1", "open"),
    h2a: version("h2", "a"),
  };
  bots.hostReset("h1");
  expect(version("h1", "a")).not.toBe(before.h1a);
  expect(version("h1", "open")).not.toBe(before.h1open);
  expect(version("h2", "a")).toBe(before.h2a);
});

test("forgetHost atomically drops Bots, unread counts, runChats, versions, and edit dialog target for that Host", () => {
  const bots = createBotStore();
  const b1 = bot("b1", "2026-12-01T00:00:00.000Z", { projectId: "p1" });
  bots.replaceHost("h1", [b1]);
  bots.setInboxSummary("h1", { runChatIds: ["rc1"], unread: { b1: 3 } });
  bots.setInboxSummary("h2", { runChatIds: ["rc2"], unread: { b2: 1 } });
  bots.schedulesChanged("h1", "b1");
  bots.inboxChanged("h1", "b1");
  bots.setDialogTarget({ bot: { ...b1, hostId: "h1" }, kind: "edit" });
  const genBefore = bots.hostGeneration("h1");

  bots.forgetHost("h1");

  expect(bots.all()).toEqual([]);
  expect(bots.isBotRunChat("rc1")).toBe(false);
  expect(bots.isBotRunChat("rc2")).toBe(true);
  expect(bots.store.getState().unread).toEqual({ "h2:b2": 1 });
  expect(bots.store.getState().inboxVersions).toEqual({});
  expect(bots.store.getState().scheduleVersions).toEqual({});
  expect(bots.store.getState().dialogTarget).toBeNull();
  expect(bots.hostGeneration("h1")).toBeGreaterThan(genBefore);
});

test("setInboxSummary keeps state referentially identical when counts and run chats did not change", () => {
  const bots = createBotStore();
  bots.setInboxSummary("h1", { runChatIds: ["rc1"], unread: { b1: 2 } });
  const before = bots.store.getState();

  bots.setInboxSummary("h1", { runChatIds: ["rc1"], unread: { b1: 2, b2: 0 } });
  expect(bots.store.getState()).toBe(before);
});
