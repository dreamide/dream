import { expect, test } from "vitest";
import { DEFAULT_CATALOG_VIEW, kindsView } from "../../host/catalog-view.js";
import { createCatalogEvents } from "./catalog-events.js";

const setup = (options = {}) => {
  const broadcasts = [];
  const catalog = createCatalogEvents({
    // One client, with the default view.
    broadcast: (messageFor) => {
      const message = messageFor(DEFAULT_CATALOG_VIEW);
      if (message) broadcasts.push(message);
    },
    epoch: "e1",
    ...options,
  });
  const resume = (cursor) => {
    const sent = [];
    catalog.resume((message) => sent.push(message), cursor);
    return sent;
  };
  return { broadcasts, catalog, resume };
};

test("each change goes to every client, numbered", () => {
  const { broadcasts, catalog } = setup();

  catalog.publish({ kind: "transcript", chatId: "a" });
  catalog.publish({ kind: "turn", chatId: "a" });

  expect(broadcasts).toEqual([
    {
      channel: "catalog",
      type: "event",
      epoch: "e1",
      seq: 1,
      event: { kind: "transcript", chatId: "a" },
    },
    {
      channel: "catalog",
      type: "event",
      epoch: "e1",
      seq: 2,
      event: { kind: "turn", chatId: "a" },
    },
  ]);
  expect(catalog.getCursor()).toEqual({ epoch: "e1", seq: 2 });
});

test("a kind the Protocol does not list is refused, not sent", () => {
  const { broadcasts, catalog } = setup();
  expect(() => catalog.publish({ kind: "chat-created" })).toThrow(
    '"chat-created" is not a catalog event kind of the Protocol.',
  );
  expect(broadcasts).toEqual([]);
  expect(catalog.getCursor()).toEqual({ epoch: "e1", seq: 0 });
});

test("a reconnecting client gets only what came after its cursor", () => {
  const { catalog, resume } = setup();
  catalog.publish({ kind: "transcript", chatId: "a" });
  catalog.publish({ kind: "queue", chatId: "a", chatIds: ["a"] });
  catalog.publish({ kind: "turn", chatId: "a", running: true });

  expect(resume({ epoch: "e1", seq: 1 }).map((m) => m.event.kind)).toEqual([
    "queue",
    "turn",
  ]);
  expect(resume({ epoch: "e1", seq: 3 })).toEqual([]);
});

test("a client the log cannot catch up is told to refetch", () => {
  const { catalog, resume } = setup({ retain: 2 });
  catalog.publish({ kind: "transcript", chatId: "a" });
  catalog.publish({ kind: "queue", chatId: "a", chatIds: ["a"] });
  catalog.publish({ kind: "turn", chatId: "a", running: true });
  const reset = { channel: "catalog", type: "reset", epoch: "e1", seq: 3 };

  expect(resume(null)).toEqual([reset]); // a first connect
  expect(resume({ epoch: "e0", seq: 3 })).toEqual([reset]); // host restarted
  expect(resume({ epoch: "e1", seq: 0 })).toEqual([reset]); // too old
  expect(resume({ epoch: "e1", seq: 9 })).toEqual([reset]); // from nowhere
  expect(resume({ epoch: "e1", seq: 1 }).map((m) => m.seq)).toEqual([2, 3]);
});

test("each client is sent only the Projects of its kinds, their chats and events", () => {
  const notesView = kindsView(["example.notes"]);
  const views = [DEFAULT_CATALOG_VIEW, kindsView(["chat"]), notesView];
  const sent = new Map(views.map((view) => [view, []]));
  const catalog = createCatalogEvents({
    broadcast: (messageFor) => {
      for (const view of views) {
        const message = messageFor(view);
        if (message) sent.get(view).push(message.event);
      }
    },
    epoch: "e1",
    viewOf: (client) => client,
  });
  catalog.index.load({
    chats: [{ id: "plain-chat", projectId: "plain" }],
    projects: [{ id: "plain", kind: "folder" }],
  });

  catalog.publish({
    chats: [{ id: "note-chat", projectId: "notes" }],
    kind: "changes",
    projects: [{ id: "notes", standalone: { kind: "example.notes" } }],
    removedChatIds: [],
    removedProjectIds: [],
  });
  catalog.publish({ chatId: "note-chat", kind: "turn", running: true });
  catalog.publish({ chatId: "plain-chat", kind: "turn", running: true });
  catalog.publish({
    chats: [],
    kind: "changes",
    projects: [],
    removedChatIds: [],
    removedProjectIds: ["notes"],
  });

  for (const view of [DEFAULT_CATALOG_VIEW, views[1]]) {
    expect(JSON.stringify(sent.get(view))).not.toContain("note");
  }
  expect(sent.get(DEFAULT_CATALOG_VIEW)).toEqual([
    { chatId: "plain-chat", kind: "turn", running: true },
  ]);
  expect(sent.get(views[1])).toEqual([]);
  expect(sent.get(notesView).map((event) => event.kind)).toEqual([
    "changes",
    "turn",
    "changes",
  ]);
  expect(sent.get(notesView)[2].removedProjectIds).toEqual(["notes"]);

  // A resumed channel replays with each client's own view, using the
  // kinds the Projects had when the events happened.
  const replay = (view) => {
    const messages = [];
    catalog.resume(
      (message) => messages.push(message.event),
      { epoch: "e1", seq: 0 },
      view,
    );
    return messages;
  };
  expect(JSON.stringify(replay(DEFAULT_CATALOG_VIEW))).not.toContain("note");
  expect(replay(notesView)).toEqual(sent.get(notesView));
});

test("an event about a removed Project's chat goes to the clients its Project went to", () => {
  const notesView = kindsView(["example.notes"]);
  const views = [DEFAULT_CATALOG_VIEW, notesView];
  const sent = new Map(views.map((view) => [view, []]));
  const catalog = createCatalogEvents({
    broadcast: (messageFor) => {
      for (const view of views) {
        const message = messageFor(view);
        if (message) sent.get(view).push(message.event);
      }
    },
    epoch: "e1",
  });
  catalog.index.load({
    chats: [
      { id: "note-chat", projectId: "notes" },
      { id: "plain-chat", projectId: "plain" },
    ],
    projects: [
      { id: "notes", kind: "example.notes" },
      { id: "plain", kind: "folder" },
    ],
  });

  catalog.publish({
    chats: [],
    kind: "changes",
    projects: [],
    removedChatIds: [],
    removedProjectIds: ["notes"],
  });
  // Its turn ends after the removal.
  catalog.publish({ chatId: "note-chat", kind: "turn", running: false });
  // A queue change names a delegated chat and its parent, of two kinds.
  catalog.publish({
    chatId: "note-chat",
    chatIds: ["note-chat", "plain-chat"],
    kind: "queue",
  });

  expect(sent.get(DEFAULT_CATALOG_VIEW)).toEqual([
    { chatId: "plain-chat", chatIds: ["plain-chat"], kind: "queue" },
  ]);
  expect(sent.get(notesView)).toEqual([
    expect.objectContaining({ kind: "changes" }),
    { chatId: "note-chat", kind: "turn", running: false },
    { chatId: "note-chat", chatIds: ["note-chat"], kind: "queue" },
  ]);
});

test("a Project removed before the index loads still routes its chats' events", () => {
  const notesView = kindsView(["example.notes"]);
  const views = [DEFAULT_CATALOG_VIEW, notesView];
  const sent = new Map(views.map((view) => [view, []]));
  const catalog = createCatalogEvents({
    broadcast: (messageFor) => {
      for (const view of views) {
        const message = messageFor(view);
        if (message) sent.get(view).push(message.event);
      }
    },
    epoch: "e1",
  });
  catalog.publish({
    chats: [],
    kind: "changes",
    projects: [],
    removedChatIds: [],
    removedProjectIds: ["gone"],
  });
  // The snapshot was read before the removal.
  catalog.index.load({
    chats: [{ id: "gone-chat", projectId: "gone" }],
    projects: [{ id: "gone", kind: "example.notes" }],
  });
  catalog.publish({ chatId: "gone-chat", kind: "turn", running: false });

  expect(JSON.stringify(sent.get(DEFAULT_CATALOG_VIEW))).not.toContain(
    "gone-chat",
  );
  expect(sent.get(notesView)).toEqual([
    { chatId: "gone-chat", kind: "turn", running: false },
  ]);
});

test("clients that show the same kinds share one view", () => {
  expect(kindsView(["folder", "chat"])).toBe(kindsView(["chat", "folder"]));
  expect(kindsView([])).toBe(DEFAULT_CATALOG_VIEW);
  expect(kindsView(["chat"])).not.toBe(DEFAULT_CATALOG_VIEW);
});
