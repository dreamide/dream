import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, test } from "vitest";
import { createCatalogEvents } from "../api/host-socket/catalog-events.js";
import { closePersistedStateDatabase } from "../persisted-state.js";
import { grantOf } from "./auth/grants.js";
import { createHostCatalog } from "./catalog.js";
import { DEFAULT_CATALOG_VIEW, grantView } from "./catalog-view.js";
import { configureHostDataDirectory } from "./host-paths.js";
import { createHostSecrets } from "./host-secrets.js";
import { createHostSettings } from "./host-settings.js";
import { createInThreadStateWriter } from "./state-writes.js";

let directory = null;

afterEach(async () => {
  closePersistedStateDatabase();
  if (directory) await rm(directory, { force: true, recursive: true });
  directory = null;
});

const setupDir = async () => {
  directory = await mkdtemp(path.join(tmpdir(), "dream-catalog-"));
  configureHostDataDirectory(path.join(directory, "data"));
  return directory;
};

test("catalog owns its CatalogIndex without needing a WebSocket event transport", async () => {
  const dir = await setupDir();
  const published = [];
  const factsDuringPublish = [];
  let catalog;
  catalog = createHostCatalog({
    events: {
      publish: (event) => {
        published.push(event);
        if (event.kind === "changes") {
          factsDuringPublish.push(catalog.projectFacts("p-owned"));
        }
      },
    },
    getWriter: () => createInThreadStateWriter(),
  });

  await catalog.applyChanges(
    {
      chats: [{ id: "c-owned", projectId: "p-owned", title: "Owned" }],
      projects: [
        {
          id: "p-owned",
          name: "Owned",
          path: path.join(dir, "owned"),
          standalone: { kind: "example.notes" },
        },
      ],
    },
    { origin: "app-a", ownerTokenId: "tok-1" },
  );

  // Even with a plain test double for `events`, the CatalogIndex was updated
  // before `events.publish` ran and reflects the project's kind and owner.
  assert.deepEqual(factsDuringPublish, [
    { id: "p-owned", kind: "example.notes", owner: "tok-1" },
  ]);
  assert.equal(catalog.index.projectOfChat("c-owned"), "p-owned");

  const ownView = grantView(
    DEFAULT_CATALOG_VIEW,
    grantOf({
      kind: "app",
      reach: { mode: "own" },
      scopes: ["view"],
      tokenId: "tok-1",
    }),
  );
  // Notes kind is hidden by DEFAULT_CATALOG_VIEW, so a default-view listing
  // filters it out while an unfiltered listing includes it.
  const unfiltered = await catalog.list();
  assert.deepEqual(
    unfiltered.projects.map((p) => p.id),
    ["p-owned"],
  );
  const filtered = await catalog.list({ view: ownView });
  assert.deepEqual(filtered.projects, []);

  // Reloading into a fresh catalog populates the index from SQLite.
  const reloaded = createHostCatalog({
    events: { publish: () => {} },
    getWriter: () => createInThreadStateWriter(),
  });
  await reloaded.loadIndex();
  assert.deepEqual(reloaded.projectFacts("p-owned"), {
    id: "p-owned",
    kind: "example.notes",
    owner: "tok-1",
  });
  assert.equal(reloaded.index.projectOfChat("c-owned"), "p-owned");
});

test("catalog shares its CatalogIndex with catalog-events and keeps facts for removed projects", async () => {
  const dir = await setupDir();
  const broadcasts = [];
  const sharedEvents = createCatalogEvents({
    broadcast: (messageFor) => {
      broadcasts.push(messageFor(DEFAULT_CATALOG_VIEW));
    },
  });
  const sharedCatalog = createHostCatalog({
    events: sharedEvents,
    getWriter: () => createInThreadStateWriter(),
  });
  assert.equal(sharedCatalog.index, sharedEvents.index);

  await sharedCatalog.applyChanges(
    {
      chats: [{ id: "c1", projectId: "p1", title: "One" }],
      projects: [{ id: "p1", name: "One", path: path.join(dir, "one") }],
    },
    { origin: "ui" },
  );
  broadcasts.length = 0;

  await sharedCatalog.applyChanges(
    { removedProjectIds: ["p1"] },
    { origin: "ui" },
  );
  assert.equal(broadcasts.length, 1);
  assert.deepEqual(broadcasts[0]?.event.removedProjectIds, ["p1"]);
  assert.deepEqual(sharedCatalog.projectFacts("p1"), {
    id: "p1",
    kind: "folder",
    owner: null,
  });
});

test("hostSettings, bots, and runs operate cleanly over the shared state bus", async () => {
  const dir = await setupDir();
  const events = [];
  const removedCalls = [];
  const catalog = createHostCatalog({
    events: { publish: (event) => events.push(event) },
    getWriter: () => createInThreadStateWriter(),
    onChatsRemoved: (removed) => removedCalls.push(removed),
  });
  const hostSettings = createHostSettings({
    bus: catalog.bus,
    secrets: createHostSecrets(path.join(dir, "data", "host-secrets.json")),
  });

  const saved = await hostSettings.update(
    { settings: { defaultPermissionMode: "ask" } },
    { origin: "client-1" },
  );
  assert.equal(saved.written, true);
  assert.equal(
    (await hostSettings.read()).settings.defaultPermissionMode,
    "ask",
  );
  assert.deepEqual(events.at(-1), {
    kind: "hostSettings",
    origin: "client-1",
  });

  const now = new Date().toISOString();
  await catalog.bots.writeBot({
    bot: {
      id: "b1",
      mcpServers: [],
      model: "m",
      name: "Helper",
      permissionLimit: "ask",
      provider: "openai",
    },
    chat: { createdAt: now, id: "c-bot", projectId: "p-bot", title: "Helper" },
    project: {
      id: "p-bot",
      name: "Helper",
      path: path.join(dir, "bot"),
      standalone: { botId: "b1", createdAt: now, kind: "bot" },
    },
    type: "create",
  });
  assert.equal((await catalog.bots.getBot("b1"))?.name, "Helper");

  await catalog.runs.mutateRunQueue({
    chatId: "c-bot",
    id: "r1",
    request: { message: { id: "m1", parts: [], role: "user" } },
    type: "enqueue",
  });
  assert.equal((await catalog.runs.runQueue("c-bot")).runs.length, 1);

  await catalog.bots.writeBot({ id: "b1", type: "remove" });
  assert.equal(removedCalls.length, 1);
  assert.deepEqual(removedCalls[0], {
    chatCheckpoints: [],
    managedFolders: [],
  });
});
