import assert from "node:assert/strict";
import type { UIMessage } from "ai";
import { test } from "vitest";
import {
  createChatConfig,
  createProjectConfig,
  DEFAULT_SETTINGS,
} from "@/lib/ide-defaults";
import type { AppSettings, ChatConfig, ProjectConfig } from "@/types/ide";
import * as workspace from "./workspace-document";

const SETTINGS: AppSettings = {
  ...DEFAULT_SETTINGS,
  defaultModel: "gpt-5-codex",
  defaultPermissionMode: "ask",
  openAiSelectedModels: ["gpt-5-codex"],
};

const liveChatsOf = (doc: workspace.WorkspaceDocument, projectId: string) =>
  doc.chats.filter(
    (chat) => chat.projectId === projectId && chat.deletedAt === null,
  );

/**
 * The invariant every operation must leave the document in: every open
 * project has a live chat, its active chat is one of them, its open chats
 * are live chats of that project with the active one among them, and the
 * active project is open. Closed projects may lack a chat but never name a
 * chat that is gone.
 */
const assertInvariant = (doc: workspace.WorkspaceDocument) => {
  for (const project of doc.projects) {
    const liveIds = new Set(liveChatsOf(doc, project.id).map((c) => c.id));
    assert.ok(liveIds.size > 0, `${project.name} has no live chat`);
    assert.ok(
      project.ui.activeChatId && liveIds.has(project.ui.activeChatId),
      `${project.name} active chat is not a live chat of it`,
    );
    for (const chatId of project.ui.openChatIds) {
      assert.ok(liveIds.has(chatId), `${project.name} shows a dead chat`);
    }
    assert.ok(
      project.ui.openChatIds.includes(project.ui.activeChatId),
      `${project.name} active chat is not open`,
    );
    assert.equal(project.ui.multiChat, project.ui.openChatIds.length > 1);
    for (const chatId of Object.keys(project.ui.chatColumnWidths)) {
      assert.ok(project.ui.openChatIds.includes(chatId));
    }
  }
  for (const project of doc.closedProjects) {
    const liveIds = new Set(liveChatsOf(doc, project.id).map((c) => c.id));
    for (const chatId of project.ui.openChatIds) {
      assert.ok(
        liveIds.has(chatId),
        `closed ${project.name} shows a dead chat`,
      );
    }
  }
  assert.ok(
    doc.activeProjectId === null ||
      doc.projects.some((project) => project.id === doc.activeProjectId),
    "active project is not open",
  );
  if (doc.activeProjectId !== null) {
    const active = doc.projects.find(
      (project) => project.id === doc.activeProjectId,
    );
    assert.ok(active, "active project exists");
  }
  for (const chat of doc.chats) {
    assert.ok(
      [...doc.projects, ...doc.closedProjects].some(
        (project) => project.id === chat.projectId,
      ),
      "chat of an unknown project",
    );
  }
};

const message = (id: string): UIMessage =>
  ({ id, parts: [{ text: id, type: "text" }], role: "user" }) as UIMessage;

const emptyDoc = (): workspace.WorkspaceDocument => ({
  activeProjectId: null,
  chats: [],
  closedProjects: [],
  draftChatIdByProject: {},

  messagesByChatId: {},
  projects: [],
});

/** A settled document with one project showing one chat. */
const seededDoc = () => {
  const project = createProjectConfig("/workspace/app", SETTINGS);
  project.model = "project-model";
  const chat = createChatConfig(project, { title: "First" });
  const doc = workspace.settle(
    {
      ...emptyDoc(),
      activeProjectId: project.id,
      chats: [chat],
      messagesByChatId: { [chat.id]: [message("m1")] },
      projects: [project],
    },
    SETTINGS,
  );
  assertInvariant(doc);
  return { chat, doc, project };
};

const projectIn = (doc: workspace.WorkspaceDocument, projectId: string) => {
  const project = doc.projects.find((item) => item.id === projectId);
  assert.ok(project, "project is open");
  return project as ProjectConfig;
};

test("opening a new project gives it a default chat on the default model", () => {
  const { doc, projectId, chatId } = workspace.openProject(
    emptyDoc(),
    SETTINGS,
    "/workspace/new",
  );

  assertInvariant(doc);
  const project = projectIn(doc, projectId);
  const chat = doc.chats.find((item) => item.id === chatId) as ChatConfig;
  assert.equal(doc.activeProjectId, projectId);
  assert.equal(project.ui.activeChatId, chatId);
  assert.equal(chat.model, "gpt-5-codex");
  assert.equal(chat.permissionMode, "ask");
  assert.deepEqual(doc.messagesByChatId[chat.id], []);
  // The fresh chat is the project's draft, reused by the next "new chat".
  assert.equal(doc.draftChatIdByProject[projectId], chatId);
});

test("reopening a closed project without chats gets the same default chat as opening one", () => {
  const { doc: initial, project } = seededDoc();
  const { doc: closed } = workspace.closeProject(initial, SETTINGS, project.id);
  assertInvariant(closed);
  assert.equal(closed.activeProjectId, null);
  // Its only chat is removed for good while it is closed.
  const { doc: orphaned } = workspace.removeChats(
    closed,
    SETTINGS,
    closed.chats.map((chat) => chat.id),
  );
  assertInvariant(orphaned);
  assert.equal(orphaned.chats.length, 0);

  const { doc, chatId } = workspace.openProject(
    orphaned,
    SETTINGS,
    project.path,
  );

  assertInvariant(doc);
  assert.equal(doc.closedProjects.length, 0);
  assert.equal(doc.projects[0]?.id, project.id);
  const chat = doc.chats.find((item) => item.id === chatId) as ChatConfig;
  // Both paths create the chat the same way: the default model, not the
  // project's own.
  assert.equal(chat.model, "gpt-5-codex");
  assert.equal(doc.draftChatIdByProject[project.id], chatId);
});

test("opening an open project brings it forward and keeps its chats", () => {
  const { chat, doc: initial, project } = seededDoc();
  const other = workspace.openProject(initial, SETTINGS, "/workspace/other");
  assert.equal(other.doc.activeProjectId, other.projectId);

  const { doc } = workspace.openProject(other.doc, SETTINGS, project.path);

  assertInvariant(doc);
  assert.equal(doc.activeProjectId, project.id);
  assert.equal(doc.projects.length, 2);
  assert.equal(projectIn(doc, project.id).ui.activeChatId, chat.id);
  assert.equal(doc.chats, other.doc.chats);

  const background = workspace.openProject(doc, SETTINGS, "/workspace/third", {
    activate: false,
  });
  assertInvariant(background.doc);
  assert.equal(background.doc.activeProjectId, project.id);
});

test("a seeded chat is shown alone and is not the project's draft", () => {
  const { doc: initial, project } = seededDoc();
  const worktree = createProjectConfig("/workspace/wt", SETTINGS);
  let seeded: ChatConfig | null = null;

  const { doc, chatId, projectId } = workspace.openProject(
    initial,
    SETTINGS,
    worktree.path,
    {
      create: (created) => ({ ...created, name: `${project.name} / wt` }),
      seed: (created) => {
        seeded = createChatConfig(created, { title: "Branched" });
        return { chat: seeded, messages: [message("m1"), message("m2")] };
      },
    },
  );

  assertInvariant(doc);
  assert.equal(chatId, (seeded as ChatConfig | null)?.id);
  const opened = projectIn(doc, projectId);
  assert.equal(opened.name, `${project.name} / wt`);
  assert.deepEqual(opened.ui.openChatIds, [chatId]);
  assert.equal(doc.messagesByChatId[chatId ?? ""]?.length, 2);
  assert.equal(doc.draftChatIdByProject[projectId], null);
  // Only the seeded chat was added: no default chat on top of it.
  assert.equal(liveChatsOf(doc, projectId).length, 1);
});

test("closing the active project shows the next one and keeps the closed one's chats", () => {
  const { chat, doc: initial, project } = seededDoc();
  const other = workspace.openProject(initial, SETTINGS, "/workspace/other", {
    activate: false,
  });

  const { doc } = workspace.closeProject(other.doc, SETTINGS, project.id);

  assertInvariant(doc);
  assert.equal(doc.activeProjectId, other.projectId);
  assert.equal(doc.projects.length, 1);
  assert.equal(doc.closedProjects[0]?.id, project.id);
  assert.equal(doc.closedProjects[0]?.ui.activeChatId, chat.id);
  assert.ok(doc.chats.some((item) => item.id === chat.id));
});

test("settle leaves untouched projects with their identity", () => {
  const { doc: initial } = seededDoc();
  const other = workspace.openProject(initial, SETTINGS, "/workspace/other");
  const before = other.doc;

  const after = workspace.settle(before, SETTINGS);

  assert.equal(after.projects, before.projects);
  assert.equal(after.chats, before.chats);
  assert.equal(after.closedProjects, before.closedProjects);

  // A reorder keeps each project object.
  const reordered = workspace.setProjects(
    before,
    SETTINGS,
    [...before.projects].reverse(),
  );
  assertInvariant(reordered);
  assert.equal(reordered.projects[0], before.projects[1]);
  assert.equal(reordered.projects[1], before.projects[0]);
});

test("settle repairs a project whose UI names chats that are gone", () => {
  const { chat, doc, project } = seededDoc();
  const broken: workspace.WorkspaceDocument = {
    ...doc,
    activeProjectId: "missing-project",
    projects: [
      {
        ...project,
        ui: {
          ...project.ui,
          activeChatId: "missing-chat",
          chatColumnWidths: { "missing-chat": 300 },
          openChatIds: ["missing-chat", chat.id],
        },
      },
    ],
  };

  const settled = workspace.settle(broken, SETTINGS);

  assertInvariant(settled);
  assert.equal(settled.activeProjectId, project.id);
  assert.equal(settled.projects[0]?.ui.activeChatId, chat.id);
  assert.deepEqual(settled.projects[0]?.ui.openChatIds, [chat.id]);
  assert.deepEqual(settled.projects[0]?.ui.chatColumnWidths, {});
  assert.equal(settled.chats.length, 1);
});

test("activateProject ignores unknown projects and null clears the selection", () => {
  const { doc, project } = seededDoc();

  const cleared = workspace.activateProject(doc, null);
  assert.equal(cleared.activeProjectId, null);
  const restored = workspace.activateProject(cleared, project.id);
  assert.equal(restored.activeProjectId, project.id);
  assert.ok(
    Date.parse(restored.projects[0]?.lastUsedAt ?? "") >=
      Date.parse(project.lastUsedAt ?? ""),
  );
  const fallback = workspace.activateProject(cleared, "missing");
  assert.equal(fallback.activeProjectId, project.id);
});

test("addChat creates a draft once and shows it again until it has messages", () => {
  const { chat: first, doc: initial, project } = seededDoc();

  const added = workspace.addChat(initial, SETTINGS, project.id, {
    title: "Second",
  });
  assertInvariant(added.doc);
  assert.equal(added.doc.chats.length, 2);
  assert.deepEqual(projectIn(added.doc, project.id).ui.openChatIds, [
    added.chatId,
  ]);
  assert.equal(added.doc.draftChatIdByProject[project.id], added.chatId);

  // Back to the first chat, then "new chat" again: the draft is reused.
  const refocused = workspace.focusChat(
    added.doc,
    SETTINGS,
    project.id,
    first.id,
  );
  assertInvariant(refocused);
  const again = workspace.addChat(refocused, SETTINGS, project.id);
  assertInvariant(again.doc);
  assert.equal(again.chatId, added.chatId);
  assert.equal(again.doc.chats.length, 2);
  assert.equal(projectIn(again.doc, project.id).ui.activeChatId, added.chatId);

  const forced = workspace.addChat(again.doc, SETTINGS, project.id, {
    forceNew: true,
  });
  assertInvariant(forced.doc);
  assert.equal(forced.doc.chats.length, 3);
  assert.equal(forced.doc.draftChatIdByProject[project.id], forced.chatId);

  const unknown = workspace.addChat(forced.doc, SETTINGS, "missing");
  assert.equal(unknown.chatId, null);
  assert.equal(unknown.doc, forced.doc);
});

test("addSplitChat opens a column and branchChat inserts after its source", () => {
  const { chat: first, doc: initial, project } = seededDoc();

  const beside = workspace.addSplitChat(initial, SETTINGS, project.id);
  assertInvariant(beside.doc);
  const ui = projectIn(beside.doc, project.id).ui;
  assert.equal(ui.multiChat, true);
  assert.deepEqual(ui.openChatIds, [first.id, beside.chatId]);
  assert.equal(ui.activeChatId, beside.chatId);

  const branched = createChatConfig(project, { title: "Branch of first" });
  const doc = workspace.branchChat(
    beside.doc,
    SETTINGS,
    { chat: branched, messages: [message("m1")] },
    first.id,
  );
  assertInvariant(doc);
  assert.deepEqual(projectIn(doc, project.id).ui.openChatIds, [
    first.id,
    branched.id,
    beside.chatId,
  ]);
  assert.equal(projectIn(doc, project.id).ui.activeChatId, branched.id);
  assert.equal(doc.messagesByChatId[branched.id]?.length, 1);

  // A branch opens beside a source that was alone, too.
  const single = workspace.closeOtherChatColumns(
    doc,
    SETTINGS,
    project.id,
    first.id,
  );
  assertInvariant(single);
  const another = createChatConfig(project, { title: "Another branch" });
  const branchedAgain = workspace.branchChat(
    single,
    SETTINGS,
    { chat: another, messages: [] },
    first.id,
  );
  assertInvariant(branchedAgain);
  assert.deepEqual(projectIn(branchedAgain, project.id).ui.openChatIds, [
    first.id,
    another.id,
  ]);
});

test("focusChat falls back to a live chat when the id is not one", () => {
  const { chat, doc, project } = seededDoc();

  const focused = workspace.focusChat(doc, SETTINGS, project.id, "missing");

  assertInvariant(focused);
  assert.equal(projectIn(focused, project.id).ui.activeChatId, chat.id);
});

test("new and selected chats take the active column and its width", () => {
  const { doc, ids, projectId } = columnsDoc();
  const [left, middle, right] = ids as [string, string, string];
  const sized = workspace.setChatColumnWidths(doc, SETTINGS, projectId, {
    [left]: 400,
    [middle]: 500,
    [right]: 600,
  });

  const added = workspace.addChat(sized, SETTINGS, projectId, {
    forceNew: true,
  });
  assertInvariant(added.doc);
  const fresh = added.chatId as string;
  const ui = projectIn(added.doc, projectId).ui;
  assert.deepEqual(ui.openChatIds, [left, fresh, right]);
  assert.equal(ui.activeChatId, fresh);
  assert.deepEqual(ui.chatColumnWidths, {
    [left]: 400,
    [fresh]: 500,
    [right]: 600,
  });

  // The replaced chat comes back into the active column.
  const back = workspace.focusChat(added.doc, SETTINGS, projectId, middle);
  assertInvariant(back);
  assert.deepEqual(projectIn(back, projectId).ui.openChatIds, ids);

  // One already open is only focused.
  const focused = workspace.focusChat(back, SETTINGS, projectId, left);
  assert.deepEqual(projectIn(focused, projectId).ui.openChatIds, ids);
  assert.equal(projectIn(focused, projectId).ui.activeChatId, left);
});

test("openSplitChat adds a column once, and closing others leaves one chat", () => {
  const { doc, ids, projectId } = columnsDoc();
  const [left, middle, right] = ids as [string, string, string];

  const single = workspace.closeOtherChatColumns(
    doc,
    SETTINGS,
    projectId,
    left,
  );
  assertInvariant(single);
  assert.deepEqual(projectIn(single, projectId).ui.openChatIds, [left]);
  assert.equal(single.chats.length, doc.chats.length);

  const side = workspace.openSplitChat(single, SETTINGS, projectId, right);
  assertInvariant(side);
  assert.deepEqual(projectIn(side, projectId).ui.openChatIds, [left, right]);
  assert.equal(projectIn(side, projectId).ui.activeChatId, right);

  const again = workspace.openSplitChat(side, SETTINGS, projectId, left);
  assert.deepEqual(projectIn(again, projectId).ui.openChatIds, [left, right]);
  assert.equal(projectIn(again, projectId).ui.activeChatId, left);

  assert.equal(
    workspace.openSplitChat(again, SETTINGS, projectId, "missing"),
    again,
  );

  // Back to one column, a new chat replaces it rather than adding another.
  const closed = workspace.closeChatColumn(again, SETTINGS, projectId, right);
  assertInvariant(closed);
  const next = workspace.focusChat(closed, SETTINGS, projectId, middle);
  assert.deepEqual(projectIn(next, projectId).ui.openChatIds, [middle]);
});

test("deleteChat hands focus to the neighbour, and the last chat's deletion makes a fresh one", () => {
  const { chat: first, doc: initial, project } = seededDoc();
  const second = workspace.addSplitChat(initial, SETTINGS, project.id);
  const third = workspace.addSplitChat(second.doc, SETTINGS, project.id);
  const focusedMiddle = workspace.focusChat(
    third.doc,
    SETTINGS,
    project.id,
    second.chatId,
  );

  const { doc: afterMiddle } = workspace.deleteChat(
    focusedMiddle,
    SETTINGS,
    second.chatId as string,
  );
  assertInvariant(afterMiddle);
  assert.deepEqual(projectIn(afterMiddle, project.id).ui.openChatIds, [
    first.id,
    third.chatId,
  ]);
  // The chat to the right of the deleted one takes its place.
  assert.equal(
    projectIn(afterMiddle, project.id).ui.activeChatId,
    third.chatId,
  );
  assert.ok(
    afterMiddle.chats.find((chat) => chat.id === second.chatId)?.deletedAt,
  );
  // The draft is the chat added last, which is still there.
  assert.equal(afterMiddle.draftChatIdByProject[project.id], third.chatId);

  const { doc: afterThird } = workspace.deleteChat(
    afterMiddle,
    SETTINGS,
    third.chatId as string,
  );
  assertInvariant(afterThird);
  assert.equal(projectIn(afterThird, project.id).ui.activeChatId, first.id);
  // Deleting the draft forgets it.
  assert.equal(afterThird.draftChatIdByProject[project.id], null);

  const { doc: afterAll } = workspace.deleteChat(
    afterThird,
    SETTINGS,
    first.id,
  );
  assertInvariant(afterAll);
  const replacement = projectIn(afterAll, project.id).ui.activeChatId;
  assert.ok(replacement && replacement !== first.id);
  assert.equal(afterAll.draftChatIdByProject[project.id], replacement);
  assert.equal(liveChatsOf(afterAll, project.id).length, 1);

  assert.equal(
    workspace.deleteChat(afterAll, SETTINGS, "missing").doc,
    afterAll,
  );
});

test("archiving a parent archives every delegated descendant, including through an archived child", () => {
  const { chat: parent, doc, project } = seededDoc();
  const child = { ...parent, id: "child", delegatedByChatId: parent.id };
  const archivedChild = {
    ...child,
    id: "archived-child",
    deletedAt: "2026-01-01T00:00:00.000Z",
  };
  const grandchild = {
    ...child,
    id: "grandchild",
    delegatedByChatId: archivedChild.id,
  };
  const branch = {
    ...parent,
    id: "branch",
    branchedFrom: { chatId: parent.id, messageId: "m1" },
  };
  const before = {
    ...doc,
    chats: [grandchild, child, parent, archivedChild, branch],
    projects: [
      {
        ...project,
        ui: {
          ...project.ui,
          multiChat: true,
          activeChatId: grandchild.id,
          openChatIds: [parent.id, grandchild.id, child.id, branch.id],
        },
      },
    ],
    draftChatIdByProject: { [project.id]: child.id },
  };

  const { doc: after } = workspace.deleteChat(before, SETTINGS, parent.id);
  assertInvariant(after);
  const archivedAt = after.chats.find(
    (chat) => chat.id === parent.id,
  )?.deletedAt;
  assert.ok(archivedAt);
  for (const id of [child.id, grandchild.id]) {
    assert.equal(
      after.chats.find((chat) => chat.id === id)?.deletedAt,
      archivedAt,
    );
  }
  assert.ok(after.chats.includes(archivedChild));
  assert.deepEqual(liveChatsOf(after, project.id), [branch]);
  assert.equal(after.projects[0].ui.activeChatId, branch.id);
  assert.equal(after.draftChatIdByProject[project.id], null);
  assert.equal(after.messagesByChatId, before.messagesByChatId);
});

test("deleting a chat of a closed project trims its UI without creating a chat", () => {
  const { chat, doc: initial, project } = seededDoc();
  const other = workspace.openProject(initial, SETTINGS, "/workspace/other");
  const { doc: closed } = workspace.closeProject(
    other.doc,
    SETTINGS,
    project.id,
  );

  const { doc } = workspace.deleteChat(closed, SETTINGS, chat.id);

  assertInvariant(doc);
  assert.equal(liveChatsOf(doc, project.id).length, 0);
  assert.deepEqual(doc.closedProjects[0]?.ui.openChatIds, []);
  assert.equal(doc.closedProjects[0]?.ui.activeChatId, null);
});

test("removeChats drops chats and transcripts and restoreChats brings soft-deleted ones back", () => {
  const { chat: first, doc: initial, project } = seededDoc();
  const second = workspace.addChat(initial, SETTINGS, project.id, {
    title: "Second",
  });
  const { doc: deleted } = workspace.deleteChat(second.doc, SETTINGS, first.id);
  assertInvariant(deleted);

  const restored = workspace.restoreChats(deleted, SETTINGS, [first.id]);
  assertInvariant(restored);
  assert.equal(
    restored.chats.find((chat) => chat.id === first.id)?.deletedAt,
    null,
  );

  const { doc: removed } = workspace.removeChats(restored, SETTINGS, [
    second.chatId as string,
  ]);
  assertInvariant(removed);
  assert.equal(removed.chats.length, 1);
  assert.equal(removed.messagesByChatId[second.chatId as string], undefined);
  assert.equal(removed.draftChatIdByProject[project.id], null);
  assert.equal(projectIn(removed, project.id).ui.activeChatId, first.id);

  assert.equal(
    workspace.removeChats(removed, SETTINGS, ["missing"]).doc,
    removed,
  );
});

test("removing every chat of an open project leaves it with a fresh one", () => {
  const { chat, doc: initial, project } = seededDoc();

  const { doc } = workspace.removeChats(initial, SETTINGS, [chat.id]);

  assertInvariant(doc);
  assert.equal(doc.chats.length, 1);
  assert.notEqual(doc.chats[0]?.id, chat.id);
  assert.equal(projectIn(doc, project.id).ui.activeChatId, doc.chats[0]?.id);
});

// ---------------------------------------------------------------------------
// Removals and hosts' catalogs
// ---------------------------------------------------------------------------

const _LOCAL = "local";

/** Two open projects, the second active, each showing one chat. */
const twoProjectDoc = () => {
  const { chat: firstChat, doc: seeded, project: first } = seededDoc();
  const opened = workspace.openProject(seeded, SETTINGS, "/workspace/other");
  assertInvariant(opened.doc);
  return {
    doc: opened.doc,
    first,
    firstChat,
    secondChatId: opened.chatId as string,
    secondId: opened.projectId,
  };
};

test("removeProjects takes projects and their chats out, reports both, and hands the active project over", () => {
  const { doc, first, secondChatId, secondId } = twoProjectDoc();
  assert.equal(doc.activeProjectId, secondId);
  assert.equal(doc.draftChatIdByProject[secondId], secondChatId);

  const removal = workspace.removeProjects(doc, SETTINGS, [secondId]);

  assertInvariant(removal.doc);
  assert.deepEqual(removal.removedProjectIds, [secondId]);
  assert.deepEqual(removal.removedChatIds, [secondChatId]);
  assert.deepEqual(
    removal.doc.projects.map((project) => project.id),
    [first.id],
  );
  assert.equal(removal.doc.activeProjectId, first.id);
  assert.equal(
    Object.hasOwn(removal.doc.draftChatIdByProject, secondId),
    false,
  );
  assert.equal(
    Object.hasOwn(removal.doc.messagesByChatId, secondChatId),
    false,
  );
});

test("a bot taken away hands over to no other Project: its view lists results", () => {
  const { doc: seeded } = seededDoc();
  const [first, second] = ["/bots/first", "/bots/second"].map(
    (path): ProjectConfig => ({
      ...createProjectConfig(path, SETTINGS),
      standalone: { createdAt: "2026-01-01T00:00:00Z", kind: "dream.bot" },
    }),
  );
  const { doc } = workspace.showStandaloneProject(
    { ...seeded, closedProjects: [first, second] },
    SETTINGS,
    second.path,
    {},
    "dream.bot",
  );
  assert.equal(doc.activeProjectId, second.id);

  const removal = workspace.removeProjects(doc, SETTINGS, [second.id]);

  assertInvariant(removal.doc);
  assert.equal(removal.doc.activeProjectId, null);
});

test("removeProjects with no known id changes nothing", () => {
  const { doc } = seededDoc();
  const removal = workspace.removeProjects(doc, SETTINGS, ["nope"]);
  assert.equal(removal.doc, doc);
  assert.deepEqual(removal.removedProjectIds, []);
  assert.deepEqual(removal.removedChatIds, []);
});

test("a host removing an open project's last chat leaves the project a fresh draft", () => {
  const { chat, doc, project } = seededDoc();

  const removal = workspace.applyCatalogChanges(doc, SETTINGS, {
    removedChatIds: [chat.id],
  });

  assertInvariant(removal.doc);
  assert.deepEqual(removal.removedChatIds, [chat.id]);
  const fresh = liveChatsOf(removal.doc, project.id);
  assert.equal(fresh.length, 1);
  assert.notEqual(fresh[0]?.id, chat.id);
  assert.equal(removal.doc.draftChatIdByProject[project.id], fresh[0]?.id);
  assert.equal(Object.hasOwn(removal.doc.messagesByChatId, chat.id), false);
});

test("catalog changes keep this window's workspace fields and its new-tab view", () => {
  const { doc: seeded, project } = seededDoc();
  const doc = workspace.activateProject(seeded, null);
  const shownUi = projectIn(doc, project.id).ui;

  const removal = workspace.applyCatalogChanges(doc, SETTINGS, {
    projects: [{ ...project, runCommand: "pnpm start", ui: {} }],
  });

  assertInvariant(removal.doc);
  assert.equal(removal.doc.activeProjectId, null);
  const updated = removal.doc.projects[0];
  assert.equal(updated?.runCommand, "pnpm start");
  assert.deepEqual(updated?.ui, shownUi);
  assert.deepEqual(removal.removedProjectIds, []);
});

/** A settled document with two projects of two chats each. */
const twoProjectsOfTwoChats = () => {
  const { doc: seeded } = seededDoc();
  const opened = workspace.openProject(seeded, SETTINGS, "/workspace/api");
  const first = opened.doc.projects[0] as ProjectConfig;
  const second = opened.doc.projects[1] as ProjectConfig;
  const doc = workspace.settle(
    {
      ...opened.doc,
      chats: [
        ...opened.doc.chats,
        createChatConfig(first, { title: "Second" }),
        createChatConfig(second, { title: "Other" }),
      ],
    },
    SETTINGS,
  );
  assertInvariant(doc);
  return doc;
};

test("a host's change to one chat leaves every other row, and the projects, as they were", () => {
  const doc = twoProjectsOfTwoChats();
  const target = doc.chats[1] as ChatConfig;

  const removal = workspace.applyCatalogChanges(doc, SETTINGS, {
    chats: [{ ...target, title: "Renamed elsewhere" }],
  });

  assertInvariant(removal.doc);
  const renamed = removal.doc.chats.find((chat) => chat.id === target.id);
  assert.equal(renamed?.title, "Renamed elsewhere");
  for (const [index, chat] of removal.doc.chats.entries()) {
    if (chat.id !== target.id) assert.equal(chat, doc.chats[index]);
  }
  assert.equal(removal.doc.projects, doc.projects);
  assert.equal(removal.doc.closedProjects, doc.closedProjects);
  assert.equal(removal.doc.messagesByChatId, doc.messagesByChatId);
  assert.equal(removal.doc.draftChatIdByProject, doc.draftChatIdByProject);
});

test("a host's catalog arriving equal to what is held changes nothing", () => {
  const doc = twoProjectsOfTwoChats();
  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

  const removal = workspace.applyCatalogChanges(doc, SETTINGS, {
    chats: doc.chats.map(copy),
    projects: doc.projects.map(copy),
  });

  assert.equal(removal.doc.chats, doc.chats);
  assert.equal(removal.doc.projects, doc.projects);
  assert.deepEqual(removal.removedChatIds, []);
  assert.deepEqual(removal.removedProjectIds, []);
});

test("a held chat still leaves with its project, and an incoming project still yields to one at its path", () => {
  const doc = twoProjectsOfTwoChats();
  const [first, second] = doc.projects as [ProjectConfig, ProjectConfig];

  const removal = workspace.applyCatalogChanges(doc, SETTINGS, {
    projects: [{ ...createProjectConfig(second.path, SETTINGS), id: "dup" }],
    removedProjectIds: [first.id],
  });

  assertInvariant(removal.doc);
  assert.deepEqual(
    removal.doc.projects.map((project) => project.id),
    [second.id],
  );
  assert.equal(removal.doc.projects[0], second);
  assert.equal(
    removal.doc.chats.some((chat) => chat.projectId === first.id),
    false,
  );
});

test("loading a host's catalog reports that host's projects it no longer has", () => {
  const { doc: local, project } = seededDoc();
  const remote = workspace.openProject(local, SETTINGS, "/srv/gone", {});
  const remoteChatId = remote.chatId as string;

  const removal = workspace.loadHostCatalog(remote.doc, SETTINGS, {
    catalog: { projects: [project], chats: local.chats },
    workspaceProjects: [],
  });

  assertInvariant(removal.doc);
  assert.deepEqual(removal.removedProjectIds, [remote.projectId]);
  assert.deepEqual(removal.removedChatIds, [remoteChatId]);
  assert.deepEqual(
    removal.doc.projects.map((item) => item.id),
    [project.id],
  );
});

test("adoptProject puts the host's project in the refused one's place with its chats and draft", () => {
  const { doc: local, project: localProject } = seededDoc();
  const refused = workspace.openProject(local, SETTINGS, "/srv/app", {});
  const draftId = refused.chatId as string;
  const kept = { ...createProjectConfig("/srv/app", SETTINGS), name: "App" };

  const removal = workspace.adoptProject(
    refused.doc,
    SETTINGS,

    refused.projectId,
    kept as unknown as Record<string, unknown> & { id: string },
  );

  assertInvariant(removal.doc);
  assert.deepEqual(
    removal.doc.projects.map((item) => item.id),
    [localProject.id, kept.id],
  );
  assert.equal(removal.doc.projects[1]?.name, "App");
  assert.equal(removal.doc.activeProjectId, kept.id);
  assert.equal(
    removal.doc.chats.find((chat) => chat.id === draftId)?.projectId,
    kept.id,
  );
  assert.equal(removal.doc.draftChatIdByProject[kept.id], draftId);
  assert.deepEqual(removal.removedProjectIds, [refused.projectId]);
  assert.deepEqual(removal.removedChatIds, []);
});

test("restore registers each project's empty active chat as its draft", () => {
  const fresh = createProjectConfig("/workspace/fresh", SETTINGS);
  const used = createProjectConfig("/workspace/used", SETTINGS);
  const freshChat = createChatConfig(fresh, { title: "Fresh" });
  const usedChat = {
    ...createChatConfig(used, { title: "Used" }),
    messageCount: 3,
  };

  const doc = workspace.restore(
    {
      activeProjectId: null,
      chats: [freshChat, usedChat],
      closedProjects: [],
      messagesByChatId: {},
      projects: [
        { ...fresh, ui: { ...fresh.ui, activeChatId: freshChat.id } },
        { ...used, ui: { ...used.ui, activeChatId: usedChat.id } },
      ],
    },
    SETTINGS,
  );

  assertInvariant(doc);
  assert.equal(doc.activeProjectId, fresh.id);
  assert.deepEqual(doc.draftChatIdByProject, { [fresh.id]: freshChat.id });
});

// ---------------------------------------------------------------------------
// Chat columns
// ---------------------------------------------------------------------------

/** One project showing three chats side by side, the middle one active. */
const columnsDoc = () => {
  const { doc: seeded, project } = seededDoc();
  const second = workspace.addSplitChat(seeded, SETTINGS, project.id);
  const third = workspace.addSplitChat(second.doc, SETTINGS, project.id);
  const doc = workspace.focusChat(
    third.doc,
    SETTINGS,
    project.id,
    second.chatId as string,
  );
  const ids = projectIn(doc, project.id).ui.openChatIds;
  assert.equal(ids.length, 3);
  assertInvariant(doc);
  return { doc, ids, projectId: project.id };
};

test("closing the active column hands focus to the one that took its place", () => {
  const { doc, ids, projectId } = columnsDoc();

  const closed = workspace.closeChatColumn(
    doc,
    SETTINGS,
    projectId,
    ids[1] as string,
  );

  assertInvariant(closed);
  const ui = projectIn(closed, projectId).ui;
  assert.deepEqual(ui.openChatIds, [ids[0], ids[2]]);
  assert.equal(ui.activeChatId, ids[2]);
  // The chat itself stays; only its column closed.
  assert.ok(closed.chats.some((chat) => chat.id === ids[1]));
});

test("the last open column cannot be closed", () => {
  const { chat, doc, project } = seededDoc();
  assert.equal(
    workspace.closeChatColumn(doc, SETTINGS, project.id, chat.id),
    doc,
  );
});

test("reordering columns moves one and keeps the active chat", () => {
  const { doc, ids, projectId } = columnsDoc();

  const moved = workspace.reorderChatColumns(doc, SETTINGS, projectId, 0, 2);

  assertInvariant(moved);
  const ui = projectIn(moved, projectId).ui;
  assert.deepEqual(ui.openChatIds, [ids[1], ids[2], ids[0]]);
  assert.equal(ui.activeChatId, ids[1]);
  assert.equal(
    workspace.reorderChatColumns(doc, SETTINGS, projectId, 0, 9),
    doc,
  );
});

test("column widths are kept only for open chats", () => {
  const { doc, ids, projectId } = columnsDoc();

  const sized = workspace.setChatColumnWidths(doc, SETTINGS, projectId, {
    [ids[0] as string]: 320,
    gone: 400,
  });

  assertInvariant(sized);
  assert.deepEqual(projectIn(sized, projectId).ui.chatColumnWidths, {
    [ids[0] as string]: 320,
  });
});

// ---------------------------------------------------------------------------
// Standalone projects
// ---------------------------------------------------------------------------

const standalone =
  (createdAt = "2026-11-16T00:00:00.000Z") =>
  (project: ProjectConfig): ProjectConfig => ({
    ...project,
    standalone: { createdAt, kind: "chat" },
  });

test("a new standalone project opens with a first chat, its draft", () => {
  const { doc, projectId, chatId, closedProjectIds } =
    workspace.showStandaloneProject(
      emptyDoc(),
      SETTINGS,
      "/home/me/.dream/chats/2026-11-16-aaaaaaaa",
      { create: standalone() },
    );

  assertInvariant(doc);
  assert.deepEqual(closedProjectIds, []);
  assert.ok(projectIn(doc, projectId).standalone);
  assert.equal(doc.draftChatIdByProject[projectId], chatId);
  assert.equal(doc.activeProjectId, projectId);
});

test("showing a standalone project leaves the busy ones it is told to keep open", () => {
  const first = workspace.showStandaloneProject(
    emptyDoc(),
    SETTINGS,
    "/chats/a",
    { create: standalone() },
  );
  const second = workspace.showStandaloneProject(
    first.doc,
    SETTINGS,
    "/chats/b",
    { create: standalone(), keepOpen: new Set([first.projectId]) },
  );

  assertInvariant(second.doc);
  assert.deepEqual(second.closedProjectIds, []);
  assert.equal(second.doc.activeProjectId, second.projectId);
  assert.deepEqual(
    second.doc.projects.map((project) => project.id),
    [first.projectId, second.projectId],
  );

  // Idle by the next switch, the first closes; the second, kept, stays.
  const third = workspace.showStandaloneProject(
    second.doc,
    SETTINGS,
    "/chats/c",
    { create: standalone(), keepOpen: new Set([second.projectId]) },
  );
  assertInvariant(third.doc);
  assert.deepEqual(third.closedProjectIds, [first.projectId]);
});

test("showing an existing standalone chat keeps the busy one open too", () => {
  const first = workspace.showStandaloneProject(
    emptyDoc(),
    SETTINGS,
    "/chats/a",
    { create: standalone() },
  );
  const second = workspace.showStandaloneProject(
    first.doc,
    SETTINGS,
    "/chats/b",
    { create: standalone() },
  );

  // Back to the first, which already exists, while the second is busy.
  const back = workspace.showStandaloneProject(
    second.doc,
    SETTINGS,
    "/chats/a",
    { keepOpen: new Set([second.projectId]) },
  );

  assertInvariant(back.doc);
  assert.deepEqual(back.closedProjectIds, []);
  assert.equal(back.doc.activeProjectId, first.projectId);
  assert.ok(back.doc.projects.some((item) => item.id === second.projectId));
});

test("deleting the shown standalone chat hands over to an open busy one", () => {
  const { doc: base } = workspace.openProject(
    emptyDoc(),
    SETTINGS,
    "/workspace/app",
  );
  const busy = workspace.showStandaloneProject(base, SETTINGS, "/chats/a", {
    create: standalone(),
  });
  const shown = workspace.showStandaloneProject(
    busy.doc,
    SETTINGS,
    "/chats/b",
    { create: standalone(), keepOpen: new Set([busy.projectId]) },
  );

  const { doc } = workspace.deleteChat(
    shown.doc,
    SETTINGS,
    shown.chatId as string,
  );

  assertInvariant(doc);
  assert.equal(doc.activeProjectId, busy.projectId);
});

test("showing a standalone project closes the other open one, with its chats", () => {
  const { doc: base, projectId: plainId } = workspace.openProject(
    emptyDoc(),
    SETTINGS,
    "/workspace/app",
  );
  const first = workspace.showStandaloneProject(base, SETTINGS, "/chats/a", {
    create: standalone(),
  });
  const second = workspace.showStandaloneProject(
    first.doc,
    SETTINGS,
    "/chats/b",
    { create: standalone() },
  );

  assertInvariant(second.doc);
  assert.deepEqual(second.closedProjectIds, [first.projectId]);
  assert.deepEqual(
    second.doc.projects.map((project) => project.id),
    [plainId, second.projectId],
  );
  assert.ok(
    second.doc.closedProjects.some((project) => project.id === first.projectId),
  );
  assert.equal(liveChatsOf(second.doc, first.projectId).length, 1);

  // Showing the first again reopens it with its chat, closing the second.
  const again = workspace.showStandaloneProject(
    second.doc,
    SETTINGS,
    "/chats/a",
  );
  assertInvariant(again.doc);
  assert.equal(again.projectId, first.projectId);
  assert.equal(again.chatId, first.chatId);
  assert.deepEqual(again.closedProjectIds, [second.projectId]);
});

test("deleting a standalone project's last live chat closes it instead of seeding one", () => {
  const shown = workspace.showStandaloneProject(
    emptyDoc(),
    SETTINGS,
    "/chats/a",
    { create: standalone() },
  );
  const { doc, closedProjectIds } = workspace.deleteChat(
    shown.doc,
    SETTINGS,
    shown.chatId as string,
  );

  assertInvariant(doc);
  assert.deepEqual(closedProjectIds, [shown.projectId]);
  assert.equal(doc.projects.length, 0);
  assert.equal(doc.activeProjectId, null);
  assert.equal(doc.closedProjects[0]?.id, shown.projectId);
  assert.equal(doc.chats.length, 1, "no default chat was seeded");

  // An ordinary project still gets a fresh chat.
  const { chat, doc: plain } = seededDoc();
  const { doc: afterPlain } = workspace.deleteChat(plain, SETTINGS, chat.id);
  assert.equal(afterPlain.projects.length, 1);
  assert.equal(
    liveChatsOf(afterPlain, afterPlain.projects[0]?.id ?? "").length,
    1,
  );
});

test("the standalone draft is the empty one on that host, open or closed", () => {
  const first = workspace.showStandaloneProject(
    emptyDoc(),
    SETTINGS,
    "/chats/a",
    { create: standalone() },
  );
  assert.equal(workspace.findStandaloneDraft(first.doc)?.id, first.projectId);

  // Once its chat has a message it is a chat, not a draft.
  const withMessage = {
    ...first.doc,
    messagesByChatId: {
      ...first.doc.messagesByChatId,
      [first.chatId as string]: [message("m1")],
    },
  };
  assert.equal(workspace.findStandaloneDraft(withMessage), null);

  // Closed (another standalone project shown), it is still found.
  const second = workspace.showStandaloneProject(
    first.doc,
    SETTINGS,
    "/chats/b",
    { create: standalone() },
  );
  assert.ok(workspace.findStandaloneDraft(second.doc));
});

test("a standalone project with no chats left is reported for removal", () => {
  const shown = workspace.showStandaloneProject(
    emptyDoc(),
    SETTINGS,
    "/chats/a",
    { create: standalone() },
  );
  const chatId = shown.chatId as string;
  const deleted = workspace.deleteChat(shown.doc, SETTINGS, chatId);
  assert.deepEqual(deleted.removedProjectIds, []);

  const removal = workspace.removeChats(deleted.doc, SETTINGS, [chatId]);
  assertInvariant(removal.doc);
  assert.deepEqual(removal.removedProjectIds, [shown.projectId]);
  assert.deepEqual(removal.removedChatIds, [chatId]);
});

test("only a standalone project losing every chat is emptied by a purge", () => {
  const shown = workspace.showStandaloneProject(
    emptyDoc(),
    SETTINGS,
    "/chats/a",
    { create: standalone() },
  );
  const first = shown.chatId as string;
  const branched = createChatConfig(projectIn(shown.doc, shown.projectId), {
    title: "Branch",
  });
  const doc = workspace.branchChat(
    shown.doc,
    SETTINGS,
    { chat: branched, messages: [] },
    first,
  );

  // A branch still holds the folder; purging both empties the project.
  assert.deepEqual(
    workspace.standaloneProjectsEmptiedBy(doc, new Set([first])),
    [],
  );
  assert.deepEqual(
    workspace
      .standaloneProjectsEmptiedBy(doc, new Set([first, branched.id]))
      .map((project) => project.id),
    [shown.projectId],
  );
  // An ordinary project is never emptied this way.
  const plain = workspace.openProject(doc, SETTINGS, "/workspace/app");
  const plainChat = projectIn(plain.doc, plain.projectId).ui.activeChatId;
  assert.deepEqual(
    workspace.standaloneProjectsEmptiedBy(
      plain.doc,
      new Set([plainChat as string]),
    ),
    [],
  );
});

test("restore keeps an open standalone project with a live chat", () => {
  const project = standalone()(createProjectConfig("/chats/a", SETTINGS));
  const chat = createChatConfig(project, { title: "Question" });
  const doc = workspace.restore(
    {
      activeProjectId: project.id,
      chats: [{ ...chat, messageCount: 2 }],
      closedProjects: [],
      messagesByChatId: {},
      projects: [project],
    },
    SETTINGS,
  );

  assertInvariant(doc);
  assert.equal(
    projectIn(doc, project.id).standalone?.createdAt,
    "2026-11-16T00:00:00.000Z",
  );
});

test("promoting a standalone project makes it an ordinary tab in its moved folder", () => {
  const first = workspace.showStandaloneProject(
    emptyDoc(),
    SETTINGS,
    "/chats/a",
    { create: standalone() },
  );
  // Closed behind a second standalone chat, then promoted.
  const second = workspace.showStandaloneProject(
    first.doc,
    SETTINGS,
    "/chats/b",
    { create: standalone() },
  );
  assert.ok(first.chatId);
  const promoted = workspace.promoteStandaloneChat(
    {
      ...second.doc,
      chats: second.doc.chats.map((chat) =>
        chat.id === first.chatId
          ? { ...chat, title: "  Release notes  " }
          : chat,
      ),
    },
    SETTINGS,
    first.chatId,
    { name: "release-notes", path: "/code/release-notes" },
  );

  assertInvariant(promoted.doc);
  const project = projectIn(promoted.doc, first.projectId);
  assert.equal(project.standalone, null);
  assert.equal(project.name, "release-notes");
  assert.equal(project.path, "/code/release-notes");
  assert.equal(promoted.doc.activeProjectId, first.projectId);
  assert.equal(liveChatsOf(promoted.doc, first.projectId).length, 1);
  // The other standalone project stays open behind the Chats tab.
  assert.ok(projectIn(promoted.doc, second.projectId).standalone);

  // An ordinary project elsewhere is left as it is.
  const again = workspace.promoteStandaloneChat(
    promoted.doc,
    SETTINGS,
    first.chatId,
    { name: "elsewhere", path: "/code/elsewhere" },
  );
  assert.equal(again.doc, promoted.doc);

  // The Host's change arrived first: the re-pointed project still opens.
  const echoed = {
    ...promoted.doc,
    activeProjectId: second.projectId,
    projects: promoted.doc.projects.map((item) =>
      item.id === first.projectId
        ? { ...item, ui: { ...item.ui, activeChatId: null } }
        : item,
    ),
  };
  const opened = workspace.promoteStandaloneChat(
    echoed,
    SETTINGS,
    first.chatId,
    { name: "release-notes", path: "/code/release-notes" },
  );
  assert.equal(opened.doc.activeProjectId, first.projectId);
  assert.equal(
    projectIn(opened.doc, first.projectId).ui.activeChatId,
    first.chatId,
  );
});

test("only a Project opened as a folder has split chats", () => {
  const chat = workspace.showStandaloneProject(
    emptyDoc(),
    SETTINGS,
    "/chats/a",
    { create: standalone() },
  );
  const { doc } = chat;

  assert.equal(
    workspace.openSplitChat(
      doc,
      SETTINGS,
      chat.projectId,
      chat.chatId as string,
    ),
    doc,
  );

  // Saved state that has it on is shown one chat at a time.
  const forced = workspace.settle(
    {
      ...doc,
      projects: doc.projects.map((project) =>
        project.id === chat.projectId
          ? { ...project, ui: { ...project.ui, multiChat: true } }
          : project,
      ),
    },
    SETTINGS,
  );
  assertInvariant(forced);
  const ui = projectIn(forced, chat.projectId).ui;
  assert.equal(ui.multiChat, false);
  assert.deepEqual(ui.openChatIds, [ui.activeChatId]);
});

test("tabs reorder and cycle within the open projects", () => {
  const { doc, project } = seededDoc();
  const next = workspace.openProject(doc, SETTINGS, "/another");
  const moved = workspace.reorderProjectTabs(next.doc, SETTINGS, 1, 0);
  assert.deepEqual(
    moved.projects.map((p) => p.id),
    [next.projectId, project.id],
  );
  assert.equal(workspace.cycleProjectTab(moved, 1).activeProjectId, project.id);
});
