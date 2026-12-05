import assert from "node:assert/strict";
import { test } from "vitest";
import type { BotRecord } from "@/types/ide";
import { createBotCatalog } from "./bot-catalog";

const bot = (id: string, createdAt: string, extra = {}): BotRecord => ({
  avatar: {},
  createdAt,
  homeChatId: `${id}-chat`,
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
  const catalog = createBotCatalog();
  catalog.replaceHost("local", [
    bot("b", "2026-12-02T00:00:02.000Z"),
    bot("a", "2026-12-02T00:00:01.000Z"),
  ]);
  catalog.replaceHost("devbox", [bot("c", "2026-12-02T00:00:00.000Z")]);
  assert.deepEqual(
    catalog.all().map((item) => [item.id, item.hostId]),
    [
      ["c", "devbox"],
      ["a", "local"],
      ["b", "local"],
    ],
  );

  catalog.replaceHost("local", [bot("a", "2026-12-02T00:00:01.000Z")]);
  assert.deepEqual(
    catalog.all().map((item) => item.id),
    ["c", "a"],
  );
  // A listing that is not a list (an older Host) changes nothing.
  catalog.replaceHost("devbox", undefined);
  assert.equal(catalog.byProject("c-project")?.hostId, "devbox");
});

test("a bots event upserts and removes, ignoring malformed rows", () => {
  const catalog = createBotCatalog();
  catalog.replaceHost("local", [bot("a", "2026-12-02T00:00:01.000Z")]);
  const before = catalog.store.getState();

  catalog.apply("local", { bots: [{ id: "broken" }] });
  assert.equal(catalog.store.getState(), before, "nothing valid, no change");

  catalog.apply("local", {
    bots: [
      bot("a", "2026-12-02T00:00:01.000Z", { name: "Ann" }),
      bot("b", "2026-12-02T00:00:02.000Z", { avatar: null }),
    ],
  });
  assert.equal(catalog.byProject("a-project")?.name, "Ann");
  assert.deepEqual(catalog.byProject("b-project")?.avatar, {});

  catalog.apply("local", { removedBotIds: ["a"] });
  assert.deepEqual(
    catalog.all().map((item) => item.id),
    ["b"],
  );
});

test("forgetting a Host drops its Bots", () => {
  const catalog = createBotCatalog();
  catalog.replaceHost("devbox", [bot("c", "2026-12-02T00:00:00.000Z")]);
  catalog.forgetHost("devbox");
  catalog.forgetHost("never-known");
  assert.deepEqual(catalog.all(), []);
  assert.equal(catalog.byProject("c-project"), null);
});

test("a listing older than an event neither revives a removed Bot nor undoes a rename", () => {
  const catalog = createBotCatalog();
  const created = "2026-12-02T00:00:00.000Z";
  catalog.replaceHost("local", [bot("a", created), bot("b", created)]);
  const staleListing = [bot("a", created), bot("b", created)];

  catalog.apply("local", {
    bots: [
      bot("a", created, { name: "Ann", updatedAt: "2026-12-02T01:00:00.000Z" }),
    ],
    removedBotIds: ["b"],
  });
  // An event adds a Bot the stale listing has not heard of.
  catalog.apply("local", { bots: [bot("c", "2026-12-02T02:00:00.000Z")] });
  catalog.replaceHost("local", staleListing);

  assert.deepEqual(
    catalog.all().map((item) => [item.id, item.name]),
    [
      ["a", "Ann"],
      ["c", "c"],
    ],
  );

  // The next listing is the Host's word again: a Bot missing from it goes.
  catalog.replaceHost("local", [
    bot("a", created, { name: "Ann", updatedAt: "2026-12-02T01:00:00.000Z" }),
  ]);
  assert.deepEqual(
    catalog.all().map((item) => item.id),
    ["a"],
  );
});

test("an event older than the held Bot is ignored", () => {
  const catalog = createBotCatalog();
  catalog.replaceHost("local", [
    bot("a", "2026-12-02T00:00:00.000Z", {
      name: "New",
      updatedAt: "2026-12-02T02:00:00.000Z",
    }),
  ]);
  catalog.apply("local", {
    bots: [
      bot("a", "2026-12-02T00:00:00.000Z", {
        name: "Old",
        updatedAt: "2026-12-02T01:00:00.000Z",
      }),
    ],
  });
  assert.equal(catalog.byProject("a-project")?.name, "New");
});

test("rows without timestamps are refused, and home chats are known", () => {
  const catalog = createBotCatalog();
  const { createdAt: _createdAt, ...noCreatedAt } = bot(
    "x",
    "2026-12-02T00:00:00.000Z",
  );
  catalog.replaceHost("local", [
    noCreatedAt,
    { ...bot("y", "2026-12-02T00:00:00.000Z"), updatedAt: 5 },
    bot("a", "2026-12-02T00:00:00.000Z"),
  ]);
  assert.deepEqual(
    catalog.all().map((item) => item.id),
    ["a"],
  );
  assert.equal(catalog.isHomeChat("a-chat"), true);
  assert.equal(catalog.isHomeChat("a-project"), false);
});
