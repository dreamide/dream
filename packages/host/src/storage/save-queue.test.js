import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";
import { createCatalogSaveQueue } from "../host/catalog-storage.js";
import { mergeTranscriptSaves } from "../host/state-writes.js";
import {
  closePersistedStateDatabase,
  loadPersistedCatalog,
} from "../persisted-state.js";

const createProject = (id, lastUsedAt) => ({
  browserUrl: "",
  id,
  icon: null,
  lastUsedAt,
  metadata: {},
  model: "",
  modelSpeed: "standard",
  name: id,
  path: path.join("C:\\projects", id),
  provider: "openai",
  reasoningEffort: null,
  runCommand: "pnpm dev",
  ui: {
    activeChatId: null,
    chatColumnWidths: {},
    chatHistoryPanelOpen: false,
    multiChat: false,
    openChatIds: [],
    panelSizes: {
      chatHistoryPanelWidth: 400,
      leftSidebarWidth: 240,
      rightPanelWidth: 520,
      terminalHeight: 260,
    },
    rightPanelOpen: true,
    rightPanelView: "git",
    savedPrompts: [],
  },
  worktree: null,
});

test("state save queue lands catalog changes before the transcript, and coalesces it", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-queue-test-"));
  const databasePath = path.join(directory, "state.db");
  const queue = createCatalogSaveQueue({ databasePath });
  const timestamp = "2026-07-19T12:00:00.000Z";
  const project = createProject("project-one", timestamp);
  const chat = {
    agentMode: "build",
    branchedFrom: null,
    createdAt: timestamp,
    deletedAt: null,
    id: "chat-one",
    messageCount: 1,
    model: "gpt-5.6",
    modelSpeed: "standard",
    permissionMode: "full-access",
    projectId: project.id,
    provider: "openai",
    reasoningEffort: null,
    remoteConversationId: null,
    remoteConversationModel: null,
    remoteConversationModelSpeed: null,
    remoteConversationProjectPath: null,
    sparklesPalette: "dream",
    title: "Chat",
    updatedAt: timestamp,
  };

  try {
    // The chat reaches the catalog first; its transcript after.
    const catalogChanges = queue.write("catalog-changes", {
      chats: [chat],
      projects: [project],
    });
    const firstMessages = queue.write("transcript", {
      chatId: chat.id,
      messages: [{ id: "message-one", parts: [], role: "user" }],
    });
    const latestMessages = queue.write("transcript", {
      chatId: chat.id,
      messages: [
        { id: "message-one", parts: [], role: "user" },
        { id: "message-two", parts: [], role: "assistant" },
      ],
    });

    const results = await Promise.all([
      catalogChanges,
      firstMessages,
      latestMessages,
    ]);
    await queue.flushAndClose();

    assert.deepEqual(results[0].chatIds, [chat.id]);
    const catalog = loadPersistedCatalog({ databasePath });
    assert.equal(catalog.chats[0]?.messageCount, 2);
  } finally {
    await queue.flushAndClose();
    closePersistedStateDatabase();
    await rm(directory, { force: true, recursive: true });
  }
});

test("queued transcript saves of one chat become one save", () => {
  const user = { id: "u1", parts: [], role: "user" };
  const early = { id: "a1", parts: [], role: "assistant" };
  const late = { id: "a1", parts: [{ text: "Done", type: "text" }] };
  const whole = { chatId: "c1", messages: [user, early] };

  // A later save of the tail keeps the queued messages before it.
  assert.deepEqual(
    mergeTranscriptSaves(whole, {
      chatId: "c1",
      fromIndex: 1,
      messages: [late],
    }),
    { chatId: "c1", fromIndex: 0, messages: [user, late] },
  );
  // Two saves of the same tail: the later one.
  assert.deepEqual(
    mergeTranscriptSaves(
      { chatId: "c1", fromIndex: 1, messages: [early] },
      { chatId: "c1", fromIndex: 1, messages: [late] },
    ),
    { chatId: "c1", fromIndex: 1, messages: [late] },
  );
  // A later whole transcript replaces a queued tail.
  assert.deepEqual(
    mergeTranscriptSaves(
      { chatId: "c1", fromIndex: 1, messages: [early] },
      whole,
    ),
    whole,
  );
  // Not one save: a gap between them, or another chat.
  assert.equal(
    mergeTranscriptSaves(whole, {
      chatId: "c1",
      fromIndex: 3,
      messages: [late],
    }),
    null,
  );
  assert.equal(
    mergeTranscriptSaves(whole, { chatId: "c2", messages: [user] }),
    null,
  );
});

test("a write no set names, or a read, is refused before it is queued", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dream-state-queue-"));
  const queue = createCatalogSaveQueue({
    databasePath: path.join(directory, "state.db"),
  });
  try {
    await assert.rejects(
      queue.write("workspace-changes", {}),
      /Unknown state write/,
    );
    await assert.rejects(queue.read("workspace"), /Unknown state read/);
  } finally {
    await queue.flushAndClose();
    await rm(directory, { force: true, recursive: true });
  }
});
