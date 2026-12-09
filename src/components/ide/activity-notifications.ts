// Notifications for chat turn outcomes (chat-turn-outcome.ts): a turn that
// finished, failed or stopped to ask something, followed here or not. A
// desktop notification while the window is in the background (in the window
// itself the project tabs and chat history already show it), and, as its own
// setting, a sound wherever the user is looking.
//
// A Bot run's chats say nothing here: a run tells its user only what it
// chose to, or that it failed or waits on them, as a Bot notification
// (bots/bot-inbox.ts). Other chats in a Bot's project (chats the user
// started) do. This module also owns the single desktop notification click
// listener, delegating Bot notifications and Bot chats to
// `handleBotNotificationClick` before falling back to ordinary chat reveal.
import { getDesktopApi } from "@/lib/electron";
import type { DesktopApi } from "@/types/ide";
import { handleBotNotificationClick } from "./bots/bot-inbox";
import { isBotRunChat } from "./bots/bot-store";
import { type ChatTurn, chatTurnOutcomes } from "./chat-turn-outcome";
import { useIdeStore } from "./ide-store";
import { playNotificationSound } from "./notification-sound";

export type ActivityNotificationKind = "finished" | "failed" | "waiting";

const NOTIFICATION_DETAIL_MAX_LENGTH = 200;

/**
 * What a change of a chat's turn is worth telling the user, if anything:
 * a running turn that started waiting on them, or a running or waiting turn
 * that ended on its own. An interrupted turn was stopped by the user (or
 * lost with its connection) and says nothing.
 */
export const getActivityNotificationKind = (
  previous: ChatTurn | undefined,
  next: ChatTurn | undefined,
): ActivityNotificationKind | null => {
  if (!previous || !next || previous.status === next.status) return null;
  if (next.status === "waiting") {
    return previous.status === "running" ? "waiting" : null;
  }
  if (previous.status !== "running" && previous.status !== "waiting") {
    return null;
  }
  return next.status === "finished" || next.status === "failed"
    ? next.status
    : null;
};

export type TranslateActivityNotification = (
  kind: ActivityNotificationKind,
  values: { project: string },
) => string;

/** Opens the chat a notification was about (ordinary chats; Bots route first). */
const showChat = (chatId: string) => {
  const state = useIdeStore.getState();
  void state.revealChat(chatId, "open").then((shown) => {
    if (shown) state.setSettingsOpen(false);
  });
};

export interface ActivityNotificationDeps {
  desktopApi?: Pick<
    DesktopApi,
    "onNotificationClicked" | "showNotification"
  > | null;
  handleBotClick?: typeof handleBotNotificationClick;
  showChat?: (chatId: string) => void;
}

/**
 * Watches chat turn outcomes and tells the user, as their settings ask: a
 * desktop notification while the window is unfocused, and a sound whether or
 * not it is. Returns how to stop.
 */
export const startActivityNotifications = (
  translate: TranslateActivityNotification,
  deps: ActivityNotificationDeps = {},
): (() => void) => {
  const desktopApi =
    deps.desktopApi !== undefined ? deps.desktopApi : getDesktopApi();
  const handleBotClick = deps.handleBotClick ?? handleBotNotificationClick;
  const openChat = deps.showChat ?? showChat;

  const stopWatching = chatTurnOutcomes.store.subscribe((state, previous) => {
    if (state.turns === previous.turns) return;
    const ide = useIdeStore.getState();
    const { chatNotificationSound, chatNotifications } = ide.settings;
    const showNotifications =
      chatNotifications && desktopApi !== null && !document.hasFocus();
    if (!showNotifications && !chatNotificationSound) return;

    let notified = false;
    for (const [chatId, entry] of Object.entries(state.turns)) {
      const kind = getActivityNotificationKind(previous.turns[chatId], entry);
      if (!kind) continue;
      const chat = ide.chats.find((item) => item.id === chatId);
      const project =
        chat && ide.projects.find((item) => item.id === chat.projectId);
      if (!chat || chat.deletedAt !== null || !project) continue;
      if (isBotRunChat(chatId)) continue;

      notified = true;
      if (!showNotifications) continue;
      const detail = entry.detail
        .trim()
        .slice(0, NOTIFICATION_DETAIL_MAX_LENGTH);
      void desktopApi?.showNotification({
        body: [translate(kind, { project: project.name }), detail]
          .filter(Boolean)
          .join("\n"),
        chatId,
        // The app's own sound plays instead of the system's.
        silent: chatNotificationSound,
        title: chat.title,
      });
    }
    // Once, however many chats changed together.
    if (notified && chatNotificationSound) playNotificationSound();
  });
  // One desktop notification click dispatcher: Bot notifications and Bot chats
  // route through `handleBotClick`; everything else opens via `openChat`.
  const stopClicks = desktopApi?.onNotificationClicked((payload) => {
    if (handleBotClick(payload)) return;
    openChat(payload.chatId);
  });

  return () => {
    stopWatching();
    stopClicks?.();
  };
};
