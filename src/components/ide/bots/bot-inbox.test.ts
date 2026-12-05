// The window's side of Bot notifications, over a mocked Route client and
// desktop: unread counts per Host, claiming and showing only on a desktop,
// how many are shown, and a click marking what it showed read.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { BotNotification, BotRecord } from "@/types/ide";

const api = vi.hoisted(() => ({
  botNotificationSummary: vi.fn(),
  deliverBotNotifications: vi.fn(),
  readBotNotifications: vi.fn(),
}));
vi.mock("@/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api-client")>();
  return { ...actual, apiClient: { ...actual.apiClient, ...api } };
});
const desktop = vi.hoisted(() => ({
  api: null as null | {
    showNotification: ReturnType<typeof vi.fn>;
    onNotificationClicked: (
      listener: (payload: { chatId: string; tag?: string }) => void,
    ) => () => void;
  },
  click: null as null | ((payload: { chatId: string; tag?: string }) => void),
}));
vi.mock("@/lib/electron", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/electron")>();
  return { ...actual, getDesktopApi: () => desktop.api };
});
const toasts = vi.hoisted(() => [] as string[]);
vi.mock("sonner", () => ({
  toast: Object.assign((text: string) => toasts.push(text), {
    dismiss: () => {},
    error: (text: string) => toasts.push(text),
  }),
}));
vi.mock("../notification-sound", () => ({ playNotificationSound: () => {} }));

const { useIdeStore } = await import("../ide-store");
const { botCatalog } = await import("./bot-catalog");
const {
  botInboxKey,
  botInboxVersionOf,
  describeBotNotification,
  startBotInbox,
  useBotInbox,
} = await import("./bot-inbox");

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
    homeChatId: `${id}-home`,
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

let focused = false;
let stop: (() => void) | null = null;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  sequence = 0;
  focused = false;
  toasts.length = 0;
  (globalThis as { document?: unknown }).document = {
    hasFocus: () => focused,
  };
  for (const mock of Object.values(api)) mock.mockReset();
  api.botNotificationSummary.mockResolvedValue({ unread: {} });
  api.deliverBotNotifications.mockResolvedValue({ notifications: [] });
  api.readBotNotifications.mockResolvedValue({ marked: 1 });
  desktop.click = null;
  desktop.api = {
    onNotificationClicked: (listener) => {
      desktop.click = listener;
      return () => {
        desktop.click = null;
      };
    },
    showNotification: vi.fn(async () => true),
  };
  useIdeStore.setState((state) => ({
    settings: {
      ...state.settings,
      chatNotificationSound: false,
      chatNotifications: true,
    },
  }));
  useBotInbox.setState({
    hostVersions: {},
    resets: {},
    runChats: {},
    unread: {},
    versions: {},
  });
  botCatalog.forgetHost("h1");
  botCatalog.forgetHost("h2");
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
  stop = startBotInbox(WORDS);
  botCatalog.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 1);
  assert.deepEqual(api.botNotificationSummary.mock.calls[0][1], {
    hostId: "h1",
  });
  // It claims only what it can show: its Bots'.
  assert.deepEqual(api.deliverBotNotifications.mock.calls[0], [
    { botIds: ["b1"] },
    { hostId: "h1" },
  ]);
  assert.equal(useBotInbox.getState().unread[botInboxKey("h1", "b1")], 2);
  const shown = desktop.api?.showNotification.mock.calls.map(
    ([payload]) => payload,
  );
  // Low urgency stays in the inbox; a Bot this window does not know is not shown.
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

  // A Bot newly known is claimed for at once; an event reads again too.
  botCatalog.apply("h1", { bots: [bot("b2")] });
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 2);
  assert.deepEqual(api.deliverBotNotifications.mock.calls[1][0], {
    botIds: ["b1", "b2"],
  });
  useBotInbox.getState().changed("h1", "b2");
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 3);
});

test("a window in front shows toasts; past three, the rest are counted", async () => {
  focused = true;
  api.deliverBotNotifications.mockResolvedValue({
    notifications: [1, 2, 3, 4, 5].map(() => notification()),
  });
  stop = startBotInbox(WORDS);
  botCatalog.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.deepEqual(toasts, [
    "Bot b1: Title 3",
    "Bot b1: Title 4",
    "Bot b1: Title 5",
    "2 more",
  ]);
  assert.equal(desktop.api?.showNotification.mock.calls.length, 0);
});

test("with desktop notifications off, a window in the background shows nothing but keeps the count", async () => {
  useIdeStore.setState((state) => ({
    settings: { ...state.settings, chatNotifications: false },
  }));
  api.botNotificationSummary.mockResolvedValue({ unread: { b1: 1 } });
  api.deliverBotNotifications.mockResolvedValue({
    notifications: [notification()],
  });
  stop = startBotInbox(WORDS);
  botCatalog.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.equal(desktop.api?.showNotification.mock.calls.length, 0);
  assert.equal(useBotInbox.getState().unread[botInboxKey("h1", "b1")], 1);
});

test("a browser window counts but never claims, so it takes nothing from a desktop", async () => {
  desktop.api = null;
  api.botNotificationSummary.mockResolvedValue({ unread: { b1: 3 } });
  stop = startBotInbox(WORDS);
  botCatalog.replaceHost("h1", [bot("b1")]);
  await settle();
  assert.equal(useBotInbox.getState().unread[botInboxKey("h1", "b1")], 3);
  assert.equal(api.deliverBotNotifications.mock.calls.length, 0);
});

test("a change heard while a Host is being read reads it again after", async () => {
  const first = Promise.withResolvers<{ unread: Record<string, number> }>();
  api.botNotificationSummary
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue({ unread: { b1: 5 } });
  stop = startBotInbox(WORDS);
  botCatalog.replaceHost("h1", [bot("b1")]);
  await settle();
  useBotInbox.getState().changed("h1", "b1");
  useBotInbox.getState().hostReset("h1");
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 1);
  first.resolve({ unread: { b1: 1 } });
  await settle();
  await settle();
  assert.equal(api.botNotificationSummary.mock.calls.length, 2);
  assert.equal(useBotInbox.getState().unread[botInboxKey("h1", "b1")], 5);
});

test("clicking a desktop notification marks that one read; another about the same chat marks nothing", async () => {
  // Claimed once: the Host gives nothing again.
  api.deliverBotNotifications.mockResolvedValueOnce({
    notifications: [
      notification({ chatId: "c1" }),
      notification({ chatId: "c1" }),
      notification({ chatId: null }),
    ],
  });
  stop = startBotInbox(WORDS);
  botCatalog.replaceHost("h1", [bot("b1")]);
  await settle();
  // One without a chat opens the home chat.
  assert.deepEqual(
    desktop.api?.showNotification.mock.calls.map(([payload]) => payload.chatId),
    ["c1", "c1", "b1-home"],
  );
  desktop.click?.({ chatId: "c1", tag: "bot-notification:n2" });
  await settle();
  assert.deepEqual(api.readBotNotifications.mock.calls, [
    [{ botId: "b1", ids: ["n2"] }, { hostId: "h1" }],
  ]);
  // Its own change: the window reads the Host again.
  assert.equal(useBotInbox.getState().hostVersions.h1, 1);
  // A turn's notification about the same chat, or one clicked twice.
  desktop.click?.({ chatId: "c1" });
  desktop.click?.({ chatId: "c1", tag: "bot-notification:n2" });
  await settle();
  assert.equal(api.readBotNotifications.mock.calls.length, 1);
  // The watcher restarting (a new language) still knows what it showed.
  stop?.();
  stop = startBotInbox(WORDS);
  desktop.click?.({ chatId: "c1", tag: "bot-notification:n1" });
  await settle();
  assert.deepEqual(api.readBotNotifications.mock.calls[1], [
    { botId: "b1", ids: ["n1"] },
    { hostId: "h1" },
  ]);
});

test("a Host that cannot be read is read again later, waiting longer each time", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    api.botNotificationSummary
      .mockRejectedValueOnce(new Error("Away."))
      .mockRejectedValueOnce(new Error("Away."))
      .mockResolvedValue({ runChatIds: [], unread: { b1: 1 } });
    stop = startBotInbox(WORDS);
    botCatalog.replaceHost("h1", [bot("b1")]);
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(api.botNotificationSummary.mock.calls.length, 1);
    await vi.advanceTimersByTimeAsync(5_000);
    assert.equal(api.botNotificationSummary.mock.calls.length, 2);
    await vi.advanceTimersByTimeAsync(5_000);
    assert.equal(api.botNotificationSummary.mock.calls.length, 2);
    await vi.advanceTimersByTimeAsync(5_000);
    assert.equal(api.botNotificationSummary.mock.calls.length, 3);
    assert.equal(useBotInbox.getState().unread[botInboxKey("h1", "b1")], 1);
  } finally {
    vi.useRealTimers();
  }
});

test("a Host's counts replace only its own, and a reset re-reads its inboxes", () => {
  const { hostReset, setSummary } = useBotInbox.getState();
  setSummary("h1", { unread: { b1: 2, b2: 0 } });
  setSummary("h2", { unread: { b1: 1 } });
  setSummary("h1", { unread: { b3: 4 } });
  assert.deepEqual(useBotInbox.getState().unread, {
    [botInboxKey("h1", "b3")]: 4,
    [botInboxKey("h2", "b1")]: 1,
  });
  // An inbox panel follows its Bot's version and its Host's resets, so
  // one open for a Bot that never changed is read again too.
  const version = (hostId: string) =>
    botInboxVersionOf(useBotInbox.getState(), hostId, "b9");
  const before = { h1: version("h1"), h2: version("h2") };
  hostReset("h2");
  assert.notEqual(version("h2"), before.h2);
  assert.equal(version("h1"), before.h1);
  assert.equal(useBotInbox.getState().hostVersions.h2, 1);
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
