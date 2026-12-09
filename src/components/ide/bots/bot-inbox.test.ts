// Bot notification orchestration: unread counts per Host, claiming and showing
// only on a desktop, click handling, retry backoff, host lifecycle isolation,
// and single-visit reveal via `revealChat(chatId, "bot")`.
import assert from "node:assert/strict";
import type { toast } from "sonner";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { BotNotification, BotRecord } from "@/types/ide";
import {
  describeBotNotification,
  handleBotNotificationClick,
  type RememberedNotification,
  showBotChat,
  startBotInbox,
} from "./bot-inbox";
import {
  type BotStore,
  botInboxKey,
  botInboxVersionOf,
  createBotStore,
  type HostBot,
} from "./bot-store";

const WORDS = {
  approval: ({ title }: { title: string }) => `Approve ${title}`,
  bots: "Bots",
  failed: ({ title }: { title: string }) => `Failed ${title}`,
  more: ({ count }: { count: number }) => `${count} more`,
  open: "Open",
};

const bot = (id: string): BotRecord =>
  ({
    avatar: {},
    createdAt: "2026-12-01T00:00:00.000Z",
    id,
    mcpServers: [],
    model: "m",
    modelSpeed: "standard",
    name: `Bot ${id}`,
    permissionLimit: "auto-accept-edits",
    projectId: `${id}-p`,
    provider: "openai",
    reasoningEffort: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
  }) as unknown as BotRecord;

let sequence = 0;
const notification = (
  fields: Partial<BotNotification> = {},
): BotNotification => ({
  body: "",
  botId: "b1",
  chatId: "run-chat",
  createdAt: new Date(Date.UTC(2026, 11, 1, 0, sequence)).toISOString(),
  id: `n${++sequence}`,
  kind: "message",
  readAt: null,
  runId: null,
  title: `Title ${sequence}`,
  urgency: "normal",
  ...fields,
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let stop: (() => void) | null = null;
let bots: BotStore;
let shownByTag: Map<string, RememberedNotification>;
let summaryReads: Map<string, number>;
let toasts: string[];
let opened: Array<{ bot: HostBot; chatId: string | null }>;
let focused: boolean;
let settings: { chatNotifications: boolean; chatNotificationSound: boolean };
let api: {
  botNotificationSummary: ReturnType<typeof vi.fn>;
  deliverBotNotifications: ReturnType<typeof vi.fn>;
  readBotNotifications: ReturnType<typeof vi.fn>;
};
let desktopApi: { showNotification: ReturnType<typeof vi.fn> } | null;

const createFakeToast = () =>
  Object.assign(
    (text: string) => {
      toasts.push(text);
    },
    {
      dismiss: () => {},
      error: (text: string) => {
        toasts.push(text);
      },
    },
  ) as unknown as typeof toast;

const start = () =>
  startBotInbox(WORDS, {
    api: api as never,
    bots,
    desktopApi: desktopApi as never,
    getSettings: () => settings,
    isFocused: () => focused,
    notifyToast: createFakeToast(),
    openBotChat: (target, chatId) => opened.push({ bot: target, chatId }),
    playSound: () => {},
    shownByTag,
    summaryReads,
  });

beforeEach(() => {
  sequence = 0;
  focused = false;
  settings = { chatNotifications: true, chatNotificationSound: false };
  toasts = [];
  opened = [];
  bots = createBotStore();
  shownByTag = new Map();
  summaryReads = new Map();
  api = {
    botNotificationSummary: vi.fn(async () => ({ unread: {} })),
    deliverBotNotifications: vi.fn(async () => ({ notifications: [] })),
    readBotNotifications: vi.fn(async () => ({ marked: 1 })),
  };
  desktopApi = { showNotification: vi.fn(async () => true) };
});

afterEach(() => {
  stop?.();
  stop = null;
});

test("a Host with Bots is read once: its unread counts, and what it gave this desktop to show", async () => {
  api.botNotificationSummary.mockResolvedValue({ unread: { b1: 2 } });
  api.deliverBotNotifications.mockResolvedValue({
    notifications: [
      notification({ body: "Two new issues.", title: "Heads up" }),
      notification({ title: "Quiet", urgency: "low" }),
      notification({
        kind: "failed",
        body: "Approval expired.",
        title: "Nightly",
      }),
      notification({ botId: "gone" }),
    ],
  });
  stop = start();
  bots.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 1);
  assert.deepEqual(api.botNotificationSummary.mock.calls[0][1], {
    hostId: "h1",
  });
  assert.deepEqual(api.deliverBotNotifications.mock.calls[0], [
    { botIds: ["b1"] },
    { hostId: "h1" },
  ]);
  assert.equal(bots.store.getState().unread[botInboxKey("h1", "b1")], 2);
  const shown = desktopApi?.showNotification.mock.calls.map(
    ([payload]) => payload,
  );
  assert.deepEqual(shown, [
    {
      body: "Heads up\nTwo new issues.",
      chatId: "run-chat",
      silent: false,
      tag: "bot-notification:n1",
      title: "Bot b1",
    },
    {
      body: "Failed Nightly\nApproval expired.",
      chatId: "run-chat",
      silent: false,
      tag: "bot-notification:n3",
      title: "Bot b1",
    },
  ]);

  bots.apply("h1", { bots: [bot("b2")] });
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 2);
  assert.deepEqual(api.deliverBotNotifications.mock.calls[1][0], {
    botIds: ["b1", "b2"],
  });
  bots.inboxChanged("h1", "b2");
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 3);
});

test("a window in front shows toasts; past three, the rest are counted", async () => {
  focused = true;
  api.deliverBotNotifications.mockResolvedValue({
    notifications: [1, 2, 3, 4, 5].map(() => notification()),
  });
  stop = start();
  bots.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.deepEqual(toasts, [
    "Bot b1: Title 3",
    "Bot b1: Title 4",
    "Bot b1: Title 5",
    "2 more",
  ]);
  assert.equal(desktopApi?.showNotification.mock.calls.length, 0);
});

test("with desktop notifications off, a window in the background shows nothing but keeps the count", async () => {
  settings.chatNotifications = false;
  api.botNotificationSummary.mockResolvedValue({ unread: { b1: 1 } });
  api.deliverBotNotifications.mockResolvedValue({
    notifications: [notification()],
  });
  stop = start();
  bots.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.equal(desktopApi?.showNotification.mock.calls.length, 0);
  assert.equal(bots.store.getState().unread[botInboxKey("h1", "b1")], 1);
});

test("a browser window counts but never claims, so it takes nothing from a desktop", async () => {
  desktopApi = null;
  api.botNotificationSummary.mockResolvedValue({ unread: { b1: 3 } });
  stop = start();
  bots.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.equal(bots.store.getState().unread[botInboxKey("h1", "b1")], 3);
  assert.equal(api.deliverBotNotifications.mock.calls.length, 0);
});

test("a change heard while a Host is being read reads it again after", async () => {
  const first = Promise.withResolvers<{ unread: Record<string, number> }>();
  api.botNotificationSummary
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ unread: { b1: 5 } });
  stop = start();
  bots.replaceHost("h1", [bot("b1")]);
  await settle();
  bots.inboxChanged("h1", "b1");
  bots.hostReset("h1");
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 1);
  first.resolve({ unread: { b1: 1 } });
  await settle();
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 2);
  assert.equal(bots.store.getState().unread[botInboxKey("h1", "b1")], 5);
});

test("clicking a desktop notification marks that one read; another about the same chat marks nothing", async () => {
  api.deliverBotNotifications.mockResolvedValueOnce({
    notifications: [
      notification({ chatId: "c1" }),
      notification({ chatId: "c1" }),
      notification({ chatId: null }),
    ],
  });
  stop = start();
  bots.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.deepEqual(
    desktopApi?.showNotification.mock.calls.map(([payload]) => payload.chatId),
    ["c1", "c1", ""],
  );

  const click = (payload: { chatId: string; tag?: string }) =>
    handleBotNotificationClick(payload, {
      api: api as never,
      bots,
      chats: () => [{ id: "c1", projectId: "b1-p" }],
      openBotChat: (target, chatId) => opened.push({ bot: target, chatId }),
      shownByTag,
    });

  assert.equal(click({ chatId: "c1", tag: "bot-notification:n2" }), true);
  await settle();
  assert.deepEqual(api.readBotNotifications.mock.calls, [
    [{ botId: "b1", ids: ["n2"] }, { hostId: "h1" }],
  ]);
  assert.equal(bots.store.getState().inboxHostVersions.h1, 1);

  assert.equal(click({ chatId: "c1" }), true);
  assert.equal(click({ chatId: "c1", tag: "bot-notification:n2" }), true);
  await settle();
  assert.equal(api.readBotNotifications.mock.calls.length, 1);

  // Ordinary chat clicks are not handled by the Bot click handler.
  assert.equal(click({ chatId: "ordinary-chat" }), false);

  // A remembered tag for a Bot no longer known still marks it read and returns
  // false so the activity dispatcher can fall through to ordinary chat reveal.
  shownByTag.set("bot-notification:orphan", {
    botId: "removed-bot",
    chatId: "c-orphan",
    hostId: "h1",
    id: "orphan",
  });
  assert.equal(
    click({ chatId: "c-orphan", tag: "bot-notification:orphan" }),
    false,
  );
  await settle();
  assert.deepEqual(api.readBotNotifications.mock.calls[1], [
    { botId: "removed-bot", ids: ["orphan"] },
    { hostId: "h1" },
  ]);

  // Restarting the watcher keeps remembered tags intact.
  stop?.();
  stop = start();
  assert.equal(click({ chatId: "c1", tag: "bot-notification:n1" }), true);
  await settle();
  assert.deepEqual(api.readBotNotifications.mock.calls[2], [
    { botId: "b1", ids: ["n1"] },
    { hostId: "h1" },
  ]);
});

test("forgetting and re-adding a Host re-reads its inbox, and an in-flight read never revives forgotten state", async () => {
  const firstRead = Promise.withResolvers<{
    runChatIds?: string[];
    unread: Record<string, number>;
  }>();
  api.botNotificationSummary
    .mockReturnValueOnce(firstRead.promise)
    .mockResolvedValueOnce({ runChatIds: ["rc2"], unread: { b1: 4 } });

  stop = start();
  bots.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 1);

  // Forget the Host while the first summary read is still in flight.
  bots.forgetHost("h1");
  firstRead.resolve({ runChatIds: ["rc1"], unread: { b1: 9 } });
  await settle();

  // Stale in-flight summary must not resurrect unread counts or run chats.
  assert.deepEqual(bots.store.getState().unread, {});
  assert.equal(bots.isBotRunChat("rc1"), false);

  // Re-adding the same Host with the same Bot reads fresh and populates state.
  bots.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 2);
  assert.equal(bots.store.getState().unread[botInboxKey("h1", "b1")], 4);
  assert.equal(bots.isBotRunChat("rc2"), true);
});

test("showBotChat reveals a live Bot chat in one atomic revealChat('bot') call", async () => {
  const revealChat = vi.fn(async () => true);
  const showBot = vi.fn(async () => true);
  const fakeStore = {
    getState: () =>
      ({
        chats: [{ deletedAt: null, id: "c1", projectId: "b1-p" }],
        revealChat,
        showBot,
      }) as never,
  };

  assert.equal(await showBotChat("b1-p", "c1", fakeStore), "shown");
  assert.deepEqual(revealChat.mock.calls, [["c1", "bot"]]);
  assert.equal(showBot.mock.calls.length, 0);

  // Missing chat falls back to showBot (for unloaded hosts), returning "gone".
  assert.equal(await showBotChat("b1-p", "missing", fakeStore), "gone");
  assert.deepEqual(showBot.mock.calls, [["b1-p"]]);
});

test("a Host that cannot be read is read again later, waiting longer each time", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    api.botNotificationSummary
      .mockRejectedValueOnce(new Error("Away."))
      .mockRejectedValueOnce(new Error("Away."))
      .mockResolvedValue({ runChatIds: [], unread: { b1: 1 } });
    stop = start();
    bots.replaceHost("h1", [bot("b1")]);
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(api.botNotificationSummary.mock.calls.length, 1);
    await vi.advanceTimersByTimeAsync(5_000);
    assert.equal(api.botNotificationSummary.mock.calls.length, 2);
    await vi.advanceTimersByTimeAsync(5_000);
    assert.equal(api.botNotificationSummary.mock.calls.length, 2);
    await vi.advanceTimersByTimeAsync(5_000);
    assert.equal(api.botNotificationSummary.mock.calls.length, 3);
    assert.equal(bots.store.getState().unread[botInboxKey("h1", "b1")], 1);
  } finally {
    vi.useRealTimers();
  }
});

test("a Host's counts replace only its own, and a reset re-reads its inboxes", () => {
  bots.setInboxSummary("h1", { unread: { b1: 2, b2: 0 } });
  bots.setInboxSummary("h2", { unread: { b1: 1 } });
  bots.setInboxSummary("h1", { unread: { b3: 4 } });
  assert.deepEqual(bots.store.getState().unread, {
    [botInboxKey("h1", "b3")]: 4,
    [botInboxKey("h2", "b1")]: 1,
  });
  const version = (hostId: string) =>
    botInboxVersionOf(bots.store.getState(), hostId, "b9");
  const before = { h1: version("h1"), h2: version("h2") };
  bots.hostReset("h2");
  assert.notEqual(version("h2"), before.h2);
  assert.equal(version("h1"), before.h1);
  assert.equal(bots.store.getState().inboxHostVersions.h2, 1);
});

test("a run's notification is put in the window's words", () => {
  assert.deepEqual(
    describeBotNotification(
      notification({ kind: "approval", title: "Deploy" }),
      WORDS,
    ),
    { detail: "", headline: "Approve Deploy" },
  );
  assert.deepEqual(
    describeBotNotification(
      notification({ body: "why", kind: "failed", title: "" }),
      WORDS,
    ),
    { detail: "why", headline: "Failed " },
  );
});
