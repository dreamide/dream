import assert from "node:assert/strict";
import { describe, test } from "vitest";
import { grantOf } from "./auth/grants.js";
import {
  createCatalogIndex,
  DEFAULT_CATALOG_VIEW,
  filterCatalogEvent,
  filterCatalogListing,
  grantView,
  kindsView,
} from "./catalog-view.js";

describe("createCatalogIndex", () => {
  test("preserves event writes that arrived before load() and keeps removed ids for later events", () => {
    const index = createCatalogIndex();

    index.own("p-new", "tok-1");
    index.observe({
      chats: [{ id: "c-new", projectId: "p-new" }],
      kind: "changes",
      projects: [
        {
          id: "p-new",
          standalone: { kind: "example.notes" },
        },
      ],
    });

    index.load({
      chats: [
        { id: "c-new", projectId: "p-stale" },
        { id: "c-old", projectId: "p-old" },
      ],
      projects: [
        { id: "p-new", kind: "folder", owner: "tok-stale" },
        { id: "p-old", kind: "chat", owner: "tok-2" },
      ],
    });

    assert.deepEqual(index.project("p-new"), {
      id: "p-new",
      kind: "example.notes",
      owner: "tok-1",
    });
    assert.equal(index.projectOfChat("c-new"), "p-new");
    assert.deepEqual(index.project("p-old"), {
      id: "p-old",
      kind: "chat",
      owner: "tok-2",
    });
    assert.equal(index.projectOfChat("c-old"), "p-old");

    const removal = {
      chats: [],
      kind: "changes",
      projects: [],
      removedChatIds: ["c-old"],
      removedProjectIds: ["p-old"],
    };
    const facts = index.factsOf(removal);
    index.observe(removal);

    assert.deepEqual(facts.projects.get("p-old"), {
      id: "p-old",
      kind: "chat",
      owner: "tok-2",
    });
    assert.equal(facts.chats.get("c-old"), "p-old");
    assert.equal(index.project("p-old")?.kind, "chat");
    assert.equal(index.projectOfChat("c-old"), "p-old");
  });
});

describe("kindsView and grantView", () => {
  test("shares identical views for equivalent kind sets and narrows unknown ids for custom kinds", () => {
    assert.equal(kindsView(undefined), DEFAULT_CATALOG_VIEW);
    assert.equal(kindsView(["chat", "folder"]), kindsView(["folder", "chat"]));

    const notesOnly = kindsView(["example.notes"]);
    assert.equal(notesOnly.sees({ kind: "example.notes" }), true);
    assert.equal(notesOnly.sees({ kind: "folder" }), false);
    assert.equal(notesOnly.sees(undefined), false);
    assert.equal(DEFAULT_CATALOG_VIEW.sees(undefined), true);
  });

  test("preserves view identity for full-reach grants and narrows own/projects grants", () => {
    const allGrant = grantOf({
      kind: "local",
      scopes: ["view", "operate", "manage"],
    });
    assert.equal(
      grantView(DEFAULT_CATALOG_VIEW, allGrant),
      DEFAULT_CATALOG_VIEW,
    );

    const ownGrant = grantOf({
      kind: "app",
      reach: { mode: "own" },
      scopes: ["view", "operate"],
      tokenId: "tok-1",
    });
    const narrowed = grantView(DEFAULT_CATALOG_VIEW, ownGrant);
    assert.equal(
      narrowed.sees({ id: "p1", kind: "folder", owner: "tok-1" }),
      true,
    );
    assert.equal(
      narrowed.sees({ id: "p2", kind: "folder", owner: "tok-2" }),
      false,
    );
    assert.equal(narrowed.sees(undefined), false);
  });
});

describe("filterCatalogEvent and filterCatalogListing", () => {
  test("filters changes, bot events, and multi-chat queue events by view", () => {
    const index = createCatalogIndex();
    index.load({
      chats: [
        { id: "c-folder", projectId: "p-folder" },
        { id: "c-note", projectId: "p-note" },
      ],
      projects: [
        { id: "p-folder", kind: "folder" },
        { id: "p-note", kind: "example.notes" },
      ],
    });

    const notesView = kindsView(["example.notes"]);
    const changesEvent = {
      chats: [
        { id: "c-folder", projectId: "p-folder" },
        { id: "c-note", projectId: "p-note" },
      ],
      kind: "changes",
      projects: [
        { id: "p-folder" },
        { id: "p-note", standalone: { kind: "example.notes" } },
      ],
      removedChatIds: ["c-folder"],
      removedProjectIds: ["p-folder"],
    };
    const filteredChanges = filterCatalogEvent(
      changesEvent,
      index.factsOf(changesEvent),
      notesView,
    );
    assert.deepEqual(
      filteredChanges?.projects.map((p) => p.id),
      ["p-note"],
    );
    assert.deepEqual(
      filteredChanges?.chats.map((c) => c.id),
      ["c-note"],
    );
    assert.deepEqual(filteredChanges?.removedProjectIds, []);
    assert.deepEqual(filteredChanges?.removedChatIds, []);

    const folderOnlyChanges = {
      chats: [],
      kind: "changes",
      projects: [{ id: "p-folder" }],
      removedChatIds: [],
      removedProjectIds: [],
    };
    assert.equal(
      filterCatalogEvent(
        folderOnlyChanges,
        index.factsOf(folderOnlyChanges),
        notesView,
      ),
      null,
    );

    const botEvent = { botId: "b1", kind: "botNotifications" };
    assert.equal(
      filterCatalogEvent(botEvent, index.factsOf(botEvent), notesView),
      null,
    );
    assert.equal(
      filterCatalogEvent(
        botEvent,
        index.factsOf(botEvent),
        DEFAULT_CATALOG_VIEW,
      ),
      botEvent,
    );

    const queueEvent = {
      chatId: "c-folder",
      chatIds: ["c-folder", "c-note"],
      kind: "queue",
    };
    const filteredQueue = filterCatalogEvent(
      queueEvent,
      index.factsOf(queueEvent),
      notesView,
    );
    assert.deepEqual(filteredQueue, {
      chatId: "c-note",
      chatIds: ["c-note"],
      kind: "queue",
    });
  });

  test("filters catalog listings including bots and active chat id lists", () => {
    const ownGrant = grantOf({
      kind: "app",
      reach: { mode: "own" },
      scopes: ["view"],
      tokenId: "tok-1",
    });
    const view = grantView(DEFAULT_CATALOG_VIEW, ownGrant);
    const listing = filterCatalogListing(
      {
        awaitingApprovalChatIds: ["c1", "c2"],
        bots: [
          { id: "b1", projectId: "p1" },
          { id: "b2", projectId: "p2" },
        ],
        chats: [
          { id: "c1", projectId: "p1" },
          { id: "c2", projectId: "p2" },
        ],
        projects: [
          { id: "p1", standalone: { botId: "b1", kind: "bot" } },
          { id: "p2", standalone: { botId: "b2", kind: "bot" } },
        ],
        runningChatIds: ["c1", "c2"],
      },
      view,
      { ownerOf: (id) => (id === "p1" ? "tok-1" : "tok-2") },
    );

    assert.deepEqual(
      listing.projects.map((p) => p.id),
      ["p1"],
    );
    assert.deepEqual(
      listing.chats.map((c) => c.id),
      ["c1"],
    );
    assert.deepEqual(
      listing.bots?.map((b) => b.id),
      ["b1"],
    );
    assert.deepEqual(listing.runningChatIds, ["c1"]);
    assert.deepEqual(listing.awaitingApprovalChatIds, ["c1"]);
  });
});
