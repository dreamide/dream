import { expect, test, vi } from "vitest";
import {
  getActivityNotificationKind,
  startActivityNotifications,
} from "./activity-notifications";
import { botStore, isBotRunChat } from "./bots/bot-store";
import type { ChatTurn, TurnStatus } from "./chat-turn-outcome";

const activity = (status: TurnStatus): ChatTurn => ({
  detail: "",
  status,
  updatedAt: 0,
});
const kind = (previous: TurnStatus | null, next: TurnStatus) =>
  getActivityNotificationKind(
    previous ? activity(previous) : undefined,
    activity(next),
  );

test("a turn that ends on its own or starts waiting is worth a notification", () => {
  expect(kind("running", "finished")).toBe("finished");
  expect(kind("running", "failed")).toBe("failed");
  expect(kind("running", "waiting")).toBe("waiting");
  expect(kind("waiting", "finished")).toBe("finished");
  expect(kind("waiting", "failed")).toBe("failed");
});

test("nothing else is", () => {
  // Stopped by the user, or lost with its connection.
  expect(kind("running", "interrupted")).toBeNull();
  // Answered, started, unchanged, or a chat first seen already settled.
  expect(kind("waiting", "running")).toBeNull();
  expect(kind("finished", "running")).toBeNull();
  expect(kind("running", "running")).toBeNull();
  expect(kind(null, "finished")).toBeNull();
  expect(kind("finished", "failed")).toBeNull();
  expect(kind("interrupted", "waiting")).toBeNull();
});

test("a Bot run's chats raise no turn notification; other chats, in a Bot's project too, do", () => {
  botStore.setInboxSummary("h1", { runChatIds: ["run-chat"], unread: {} });
  expect(isBotRunChat("run-chat")).toBe(true);
  expect(isBotRunChat("home")).toBe(false);
  expect(isBotRunChat("started-by-the-user")).toBe(false);
  botStore.setInboxSummary("h1", { unread: {} });
  expect(isBotRunChat("run-chat")).toBe(false);
});

test("desktop notification clicks route Bot notifications through handleBotClick without double-opening ordinary chat reveal", () => {
  const listeners: Array<(payload: { chatId: string; tag?: string }) => void> =
    [];
  const unsubscribe = vi.fn();
  const handleBotClick = vi.fn(({ tag }: { chatId: string; tag?: string }) =>
    Boolean(tag?.startsWith("bot-notification:")),
  );
  const showChat = vi.fn();

  const stop = startActivityNotifications(() => "", {
    desktopApi: {
      onNotificationClicked: (listener) => {
        listeners.push(listener);
        return unsubscribe;
      },
      showNotification: vi.fn(async () => true),
    },
    handleBotClick,
    showChat,
  });

  try {
    expect(listeners).toHaveLength(1);
    const dispatch = listeners[0];
    // Bot notification click is claimed by handleBotClick and does not call showChat.
    dispatch({ chatId: "c-bot", tag: "bot-notification:n1" });
    expect(handleBotClick).toHaveBeenCalledTimes(1);
    expect(showChat).not.toHaveBeenCalled();

    // Ordinary chat click falls through to showChat.
    dispatch({ chatId: "c-ordinary" });
    expect(handleBotClick).toHaveBeenCalledTimes(2);
    expect(showChat).toHaveBeenCalledWith("c-ordinary");
  } finally {
    stop();
  }
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});
