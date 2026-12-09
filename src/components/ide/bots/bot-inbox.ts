/**
 * Bot notification delivery, click handling, and chat reveal (GLOSSARY.md,
 * Bot notification). State lives in `bot-store.ts`; this module orchestrates
 * Host polling, desktop/toast delivery, and opening a Bot's chat or Activity
 * panel in a single navigation visit (`revealChat(chatId, "bot")`).
 *
 * Showing is a claim on the Host: the first desktop window to claim a
 * notification shows it, once, as a toast while the window is in front or a
 * desktop notification while it is not (the desktop's setting decides). A
 * window claims only the notifications of Bots it knows, so it can show each;
 * a browser window claims nothing, so it never takes one from a desktop.
 */
import { useTranslations } from "next-intl";
import { createElement, useMemo } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { type ApiClient, apiClient } from "@/lib/api-client";
import { getDesktopApi } from "@/lib/electron";
import type { BotNotification, DesktopApi } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { playNotificationSound } from "../notification-sound";
import { showBotPanel } from "./bot-panels";
import { type BotStore, botStore, type HostBot } from "./bot-store";

/**
 * Shows a Bot with its Activity view open, where its notifications are.
 * False when the Bot cannot be shown.
 */
export const showBotActivity = (hostId: string, botId: string) =>
  showBotPanel(hostId, botId, "botActivity");

/** Marks a Bot's notifications read on its Host: `ids`, or all of them. */
export const markBotNotificationsRead = async (
  hostId: string,
  botId: string,
  ids?: string[],
  deps: {
    api?: Pick<ApiClient, "readBotNotifications">;
    bots?: BotStore;
  } = {},
) => {
  const api = deps.api ?? apiClient;
  const bots = deps.bots ?? botStore;
  await api.readBotNotifications(ids ? { botId, ids } : { botId }, {
    hostId,
  });
  // The Host does not tell this window of its own change.
  bots.inboxChanged(hostId, botId);
};

export type BotChatShown = "shown" | "unable" | "gone";

/**
 * Shows a Bot with one of its chats open. When the chat is already loaded,
 * `revealChat(chatId, "bot")` opens the Bot and focuses the chat in a single
 * workspace transition (one navigation visit). When the Bot's Host is not
 * loaded yet, falls back to reaching the Host via `showBot` first, then
 * reveals the chat.
 */
export const showBotChat = async (
  projectId: string,
  chatId: string,
  store: Pick<typeof useIdeStore, "getState"> = useIdeStore,
): Promise<BotChatShown> => {
  const hasLiveChat = () =>
    store
      .getState()
      .chats.some(
        (chat) =>
          chat.id === chatId &&
          chat.projectId === projectId &&
          chat.deletedAt === null,
      );
  if (hasLiveChat()) {
    return (await store.getState().revealChat(chatId, "bot"))
      ? "shown"
      : "unable";
  }
  // If the Bot's remote Host wasn't connected yet, reach & load it once, then
  // reveal the chat if it exists on that Host.
  if (!(await store.getState().showBot(projectId))) return "unable";
  if (!hasLiveChat()) return "gone";
  return (await store.getState().revealChat(chatId, "bot"))
    ? "shown"
    : "unable";
};

/** The words a shown notification is put in, in the user's language. */
export interface BotInboxWords {
  failed: (values: { title: string }) => string;
  approval: (values: { title: string }) => string;
  more: (values: { count: number }) => string;
  open: string;
  bots: string;
}

/** The words of a run's notification, in the user's language. */
export const useBotNotificationWords = () => {
  const t = useTranslations("bots");
  return useMemo(
    () => ({
      approval: (values: { title: string }) =>
        values.title
          ? t("notificationApproval", values)
          : t("notificationApprovalUntitled"),
      failed: (values: { title: string }) =>
        values.title
          ? t("notificationFailed", values)
          : t("notificationFailedUntitled"),
    }),
    [t],
  );
};

/** How many notifications are shown one by one; the rest are counted. */
const SHOWN_SINGLY = 3;
/** How many desktop notifications a click is matched back to. */
const SHOWN_REMEMBERED = 100;
const BODY_MAX_LENGTH = 300;
/** How long a Host that could not be read waits, at first and at most. */
const RETRY_MS = 5_000;
const RETRY_MAX_MS = 300_000;
const TAG_PREFIX = "bot-notification:";

/** What a notification says, as a headline and its details. */
export const describeBotNotification = (
  notification: BotNotification,
  words: Pick<BotInboxWords, "approval" | "failed">,
): { headline: string; detail: string } => {
  if (notification.kind === "message")
    return { detail: notification.body, headline: notification.title };
  const title = notification.title || "";
  return notification.kind === "failed"
    ? { detail: notification.body, headline: words.failed({ title }) }
    : { detail: "", headline: words.approval({ title }) };
};

export interface RememberedNotification {
  hostId: string;
  botId: string;
  id: string;
  chatId: string | null;
}

/**
 * The desktop notifications shown, by tag, for their clicks. Kept across
 * restarts of the watcher (a change of language), as the notifications
 * stay on screen.
 */
const defaultShownByTag = new Map<string, RememberedNotification>();
/** The latest summary read of each Host; an older answer is dropped. */
const defaultSummaryReads = new Map<string, number>();

/** Shows a Bot's chat a notification opens, else its activity. */
const openBotChatDefault = (bot: HostBot, chatId: string | null) => {
  if (!chatId) {
    void showBotActivity(bot.hostId, bot.id);
    return;
  }
  void showBotChat(bot.projectId, chatId).then((shown) => {
    if (shown === "shown") useIdeStore.getState().setSettingsOpen(false);
    else void showBotActivity(bot.hostId, bot.id);
  });
};

export interface BotNotificationClickDeps {
  api?: Pick<ApiClient, "readBotNotifications">;
  bots?: BotStore;
  chats?: () => ReadonlyArray<{ id: string; projectId: string }>;
  openBotChat?: (bot: HostBot, chatId: string | null) => void;
  shownByTag?: Map<string, RememberedNotification>;
}

/**
 * Handles a desktop notification click if it belongs to a Bot notification or
 * a Bot's chat. Returns `true` when handled so the unified click dispatcher in
 * `activity-notifications.ts` does not also run ordinary chat reveal.
 */
export const handleBotNotificationClick = (
  { chatId, tag }: { chatId: string; tag?: string },
  {
    api = apiClient,
    bots = botStore,
    chats = () => useIdeStore.getState().chats,
    openBotChat = openBotChatDefault,
    shownByTag = defaultShownByTag,
  }: BotNotificationClickDeps = {},
): boolean => {
  const shown = tag ? shownByTag.get(tag) : undefined;
  if (shown && tag) {
    shownByTag.delete(tag);
    void markBotNotificationsRead(shown.hostId, shown.botId, [shown.id], {
      api,
      bots,
    }).catch(() => {});
  }
  const bot = shown
    ? bots.byId(shown.hostId, shown.botId)
    : (() => {
        const projectId = chats().find((chat) => chat.id === chatId)?.projectId;
        return projectId ? bots.byProject(projectId) : null;
      })();
  if (!bot) return false;
  openBotChat(bot, (shown ? shown.chatId : chatId) || null);
  return true;
};

export interface BotInboxDependencies {
  api?: Pick<
    ApiClient,
    | "botNotificationSummary"
    | "deliverBotNotifications"
    | "readBotNotifications"
  >;
  bots?: BotStore;
  desktopApi?: Pick<DesktopApi, "showNotification"> | null;
  getSettings?: () => {
    chatNotifications: boolean;
    chatNotificationSound: boolean;
  };
  isFocused?: () => boolean;
  notifyToast?: typeof toast;
  openBotChat?: (bot: HostBot, chatId: string | null) => void;
  playSound?: () => void;
  shownByTag?: Map<string, RememberedNotification>;
  summaryReads?: Map<string, number>;
}

/**
 * Keeps every Bot's unread count and shows what nobody has shown, for as
 * long as this window lives (in the desktop's tray too). Returns how to stop.
 */
export const startBotInbox = (
  words: BotInboxWords,
  deps: BotInboxDependencies = {},
): (() => void) => {
  const api = deps.api ?? apiClient;
  const bots = deps.bots ?? botStore;
  const desktopApi =
    deps.desktopApi !== undefined ? deps.desktopApi : getDesktopApi();
  const getSettings =
    deps.getSettings ?? (() => useIdeStore.getState().settings);
  const isFocused = deps.isFocused ?? (() => document.hasFocus());
  const notifyToast = deps.notifyToast ?? toast;
  const openBotChat = deps.openBotChat ?? openBotChatDefault;
  const playSound = deps.playSound ?? playNotificationSound;
  const shownByTag = deps.shownByTag ?? defaultShownByTag;
  const summaryReads = deps.summaryReads ?? defaultSummaryReads;

  let stopped = false;
  /** What each Host was last read for: its version and the Bots known. */
  const read = new Map<string, string>();
  /** Hosts being read, and those to read again once that is done. */
  const reading = new Set<string>();
  const again = new Set<string>();
  const retries = new Map<
    string,
    { delay: number; timer: ReturnType<typeof setTimeout> | null }
  >();

  const open = (bot: HostBot, notification: BotNotification) => {
    void markBotNotificationsRead(bot.hostId, bot.id, [notification.id], {
      api,
      bots,
    }).catch(() => {});
    openBotChat(bot, notification.chatId);
  };

  const remember = (tag: string, entry: RememberedNotification) => {
    shownByTag.set(tag, entry);
    const oldest = shownByTag.keys().next().value;
    if (shownByTag.size > SHOWN_REMEMBERED && oldest) shownByTag.delete(oldest);
  };

  const show = (hostId: string, notifications: BotNotification[]) => {
    const { chatNotificationSound, chatNotifications } = getSettings();
    const shown = notifications.flatMap((notification) => {
      const bot = bots.byId(hostId, notification.botId);
      return bot && notification.urgency !== "low"
        ? [{ bot, notification }]
        : [];
    });
    if (shown.length === 0) return;
    const inFront = isFocused();
    if (inFront || chatNotifications) {
      for (const { bot, notification } of shown.slice(-SHOWN_SINGLY)) {
        const { detail, headline } = describeBotNotification(
          notification,
          words,
        );
        const body = detail.trim().slice(0, BODY_MAX_LENGTH);
        if (inFront) {
          const id = `${TAG_PREFIX}${notification.id}`;
          notifyToast(`${bot.name}: ${headline}`, {
            // An element, so a click on the toast itself does not dismiss it
            // the way a { label, onClick } action does.
            action: createElement(
              Button,
              {
                onClick: () => {
                  notifyToast.dismiss(id);
                  open(bot, notification);
                },
                size: "sm",
              },
              words.open,
            ),
            description: body || undefined,
            duration: notification.urgency === "high" ? 15_000 : 6_000,
            id,
          });
          continue;
        }
        const chatId = notification.chatId;
        const tag = `${TAG_PREFIX}${notification.id}`;
        remember(tag, { botId: bot.id, chatId, hostId, id: notification.id });
        void desktopApi?.showNotification({
          body: [headline, body].filter(Boolean).join("\n"),
          chatId: chatId ?? "",
          silent: chatNotificationSound,
          tag,
          title: bot.name,
        });
      }
      const more = shown.length - SHOWN_SINGLY;
      if (more > 0) {
        const text = words.more({ count: more });
        if (inFront) notifyToast(text);
        else
          void desktopApi?.showNotification({
            body: text,
            chatId: "",
            silent: chatNotificationSound,
            title: words.bots,
          });
      }
    }
    if (chatNotificationSound) playSound();
  };

  /** Reads a Host again later, waiting longer each time it cannot be read. */
  const retry = (hostId: string) => {
    if (stopped) return;
    const previous = retries.get(hostId);
    if (previous?.timer) return;
    const delay = previous
      ? Math.min(previous.delay * 2, RETRY_MAX_MS)
      : RETRY_MS;
    const timer = setTimeout(() => {
      retries.set(hostId, { delay, timer: null });
      read.delete(hostId);
      sync();
    }, delay);
    retries.set(hostId, { delay, timer });
  };

  const refresh = async (hostId: string, botIds: string[]) => {
    if (reading.has(hostId)) {
      again.add(hostId);
      return;
    }
    reading.add(hostId);
    const generation = bots.hostGeneration(hostId);
    const isCurrentHost = () =>
      bots.hostGeneration(hostId) === generation &&
      (bots.store.getState().botsByHost[hostId]?.length ?? 0) > 0;
    try {
      const mine = (summaryReads.get(hostId) ?? 0) + 1;
      summaryReads.set(hostId, mine);
      const summary = await api.botNotificationSummary({}, { hostId });
      if (summaryReads.get(hostId) === mine && !stopped && isCurrentHost()) {
        bots.setInboxSummary(hostId, summary);
      }
      if (desktopApi && !stopped && isCurrentHost()) {
        const { notifications } = await api.deliverBotNotifications(
          { botIds },
          { hostId },
        );
        // Claimed: shown even if this watcher stopped meanwhile, as no
        // other window will show them — unless the Host itself was forgotten.
        if (isCurrentHost()) show(hostId, notifications);
      }
      const pending = retries.get(hostId)?.timer;
      if (pending) clearTimeout(pending);
      retries.delete(hostId);
    } catch (error) {
      // An older Host has no inbox; one out of reach is read again later.
      console.warn(`[bots] Unable to read the inbox of host ${hostId}.`, error);
      read.delete(hostId);
      if (isCurrentHost()) retry(hostId);
    } finally {
      reading.delete(hostId);
      if (again.delete(hostId)) {
        read.delete(hostId);
        sync();
      }
    }
  };

  function sync() {
    if (stopped) return;
    const { botsByHost, inboxHostVersions } = bots.store.getState();
    const activeHosts = new Set<string>();
    for (const [hostId, hostBots] of Object.entries(botsByHost)) {
      if (hostBots.length > 0) activeHosts.add(hostId);
    }
    // Drop cached keys and pending retries for Hosts that were forgotten or
    // have no Bots left, so re-adding the same Host always reads fresh.
    for (const hostId of [...read.keys()]) {
      if (!activeHosts.has(hostId)) {
        read.delete(hostId);
        again.delete(hostId);
      }
    }
    for (const [hostId, pending] of [...retries.entries()]) {
      if (!activeHosts.has(hostId)) {
        if (pending.timer) clearTimeout(pending.timer);
        retries.delete(hostId);
      }
    }
    for (const [hostId, hostBots] of Object.entries(botsByHost)) {
      if (hostBots.length === 0) continue;
      const botIds = hostBots.map((bot) => bot.id).sort();
      // A Bot newly known or a Host re-added after forgetHost may have
      // notifications nobody has read or claimed yet.
      const key = `${bots.hostGeneration(hostId)}|${inboxHostVersions[hostId] ?? 0}|${botIds.join(",")}`;
      if (read.get(hostId) === key) continue;
      read.set(hostId, key);
      void refresh(hostId, botIds);
    }
  }

  const stopStore = bots.store.subscribe((state, previous) => {
    if (
      state.botsByHost !== previous.botsByHost ||
      state.inboxHostVersions !== previous.inboxHostVersions
    ) {
      sync();
    }
  });
  sync();

  return () => {
    stopped = true;
    stopStore();
    for (const { timer } of retries.values()) if (timer) clearTimeout(timer);
    retries.clear();
  };
};
