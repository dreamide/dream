/**
 * Each Bot's inbox in this window (GLOSSARY.md, Bot notification): how many
 * notifications each Bot has unread, read again whenever its Host says they
 * changed or this window may have missed it, and showing the ones nobody has
 * shown yet. With the counts come the chats that are Bot runs', whose turns
 * activity-notifications.ts leaves to these.
 *
 * Showing is a claim on the Host: the first desktop window to claim a
 * notification shows it, once, as a toast while the window is in front or a
 * desktop notification while it is not (the desktop's setting decides). A
 * window claims only the notifications of Bots it knows, so it can show
 * each; a browser window claims nothing, so it never takes one from a
 * desktop.
 */
import { useTranslations } from "next-intl";
import { createElement, useMemo } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { Button } from "@/components/ui/button";
import { apiClient } from "@/lib/api-client";
import { getDesktopApi } from "@/lib/electron";
import type { BotNotification } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { playNotificationSound } from "../notification-sound";
import { botCatalog, type HostBot } from "./bot-catalog";
import { showBotPanel } from "./bot-panels";

interface BotInboxState {
  /** Unread notifications, by `host:bot`. */
  unread: Record<string, number>;
  /** The chats that are Bot runs', by host. */
  runChats: Record<string, ReadonlySet<string>>;
  /** Bumped when a Host says a Bot's notifications changed, by `host:bot`. */
  versions: Record<string, number>;
  /** Bumped when anything of a Host's may have changed, by host. */
  hostVersions: Record<string, number>;
  /** Bumped when a Host's events may have been missed, by host. */
  resets: Record<string, number>;
  changed: (hostId: string, botId: string) => void;
  /** A Host's events may have been missed: everything from it is re-read. */
  hostReset: (hostId: string) => void;
  setSummary: (
    hostId: string,
    summary: { unread: Record<string, number>; runChatIds?: string[] },
  ) => void;
}

export const botInboxKey = (hostId: string, botId: string) =>
  `${hostId}:${botId}`;

const bump = (versions: Record<string, number>, key: string) => ({
  ...versions,
  [key]: (versions[key] ?? 0) + 1,
});

export const useBotInbox = create<BotInboxState>((set) => ({
  changed: (hostId, botId) =>
    set((state) => ({
      hostVersions: bump(state.hostVersions, hostId),
      versions: bump(state.versions, botInboxKey(hostId, botId)),
    })),
  hostReset: (hostId) =>
    set((state) => ({
      hostVersions: bump(state.hostVersions, hostId),
      resets: bump(state.resets, hostId),
    })),
  hostVersions: {},
  resets: {},
  runChats: {},
  setSummary: (hostId, { unread, runChatIds = [] }) =>
    set((state) => {
      const next = Object.fromEntries(
        Object.entries(state.unread).filter(
          ([key]) => !key.startsWith(`${hostId}:`),
        ),
      );
      for (const [botId, count] of Object.entries(unread)) {
        if (typeof count === "number" && count > 0) {
          next[botInboxKey(hostId, botId)] = count;
        }
      }
      return {
        runChats: { ...state.runChats, [hostId]: new Set(runChatIds) },
        unread: next,
      };
    }),
  unread: {},
  versions: {},
}));

/**
 * Shows a Bot with its Activity view open, where its notifications are.
 * False when the Bot cannot be shown.
 */
export const showBotActivity = (hostId: string, botId: string) =>
  showBotPanel(hostId, botId, "botActivity");

/**
 * What a Bot's notifications were last said to be, as one value that moves
 * whenever they may have changed: its own changes, or its Host's.
 */
export const botInboxVersionOf = (
  state: Pick<BotInboxState, "resets" | "versions">,
  hostId: string,
  botId: string,
) =>
  `${state.versions[botInboxKey(hostId, botId)] ?? 0}:${state.resets[hostId] ?? 0}`;

/** A Bot's `botInboxVersionOf`, for the activity that lists its inbox. */
export const useBotInboxVersion = (hostId: string, botId: string) =>
  useBotInbox((state) => botInboxVersionOf(state, hostId, botId));

/** How many notifications a Bot has unread. */
export const useBotUnread = (hostId: string, botId: string) =>
  useBotInbox((state) => state.unread[botInboxKey(hostId, botId)] ?? 0);

/** Whether a chat is one of a Bot run's, as its Host last said. */
export const isBotRunChat = (chatId: string) =>
  Object.values(useBotInbox.getState().runChats).some((chats) =>
    chats.has(chatId),
  );

/** Marks a Bot's notifications read on its Host: `ids`, or all of them. */
export const markBotNotificationsRead = async (
  hostId: string,
  botId: string,
  ids?: string[],
) => {
  await apiClient.readBotNotifications(ids ? { botId, ids } : { botId }, {
    hostId,
  });
  // The Host does not tell this window of its own change.
  useBotInbox.getState().changed(hostId, botId);
};

export type BotChatShown = "shown" | "unable" | "gone";

/** Shows a Bot with one of its chats open, if that chat still exists. */
export const showBotChat = async (
  projectId: string,
  chatId: string,
): Promise<BotChatShown> => {
  const exists = () =>
    useIdeStore
      .getState()
      .chats.some((chat) => chat.id === chatId && !chat.deletedAt);
  if (!(await useIdeStore.getState().showBot(projectId))) return "unable";
  if (!exists()) return "gone";
  useIdeStore.getState().setActiveChatId(projectId, chatId);
  const shown = useIdeStore
    .getState()
    .projects.find((project) => project.id === projectId)?.ui.activeChatId;
  return shown === chatId ? "shown" : "gone";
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

/**
 * The desktop notifications shown, by tag, for their clicks. Kept across
 * restarts of the watcher (a change of language), as the notifications
 * stay on screen.
 */
const shownByTag = new Map<
  string,
  { hostId: string; botId: string; id: string; chatId: string | null }
>();
/** The latest summary read of each Host; an older answer is dropped. */
const summaryReads = new Map<string, number>();

/** Shows a Bot's chat a notification opens, else its activity. */
const openBotChat = (bot: HostBot, chatId: string | null) => {
  if (!chatId) {
    void showBotActivity(bot.hostId, bot.id);
    return;
  }
  void showBotChat(bot.projectId, chatId).then((shown) => {
    if (shown === "shown") useIdeStore.getState().setSettingsOpen(false);
    else void showBotActivity(bot.hostId, bot.id);
  });
};

/**
 * Keeps every Bot's unread count and shows what nobody has shown, for as
 * long as this window lives (in the desktop's tray too). Returns how to stop.
 */
export const startBotInbox = (words: BotInboxWords): (() => void) => {
  const desktopApi = getDesktopApi();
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

  const botOf = (hostId: string, botId: string): HostBot | null =>
    botCatalog.store
      .getState()
      .botsByHost[hostId]?.find((bot) => bot.id === botId) ?? null;

  const open = (bot: HostBot, notification: BotNotification) => {
    void markBotNotificationsRead(bot.hostId, bot.id, [notification.id]).catch(
      () => {},
    );
    openBotChat(bot, notification.chatId);
  };

  const remember = (
    tag: string,
    entry: { hostId: string; botId: string; id: string; chatId: string | null },
  ) => {
    shownByTag.set(tag, entry);
    const oldest = shownByTag.keys().next().value;
    if (shownByTag.size > SHOWN_REMEMBERED && oldest) shownByTag.delete(oldest);
  };

  const show = (hostId: string, notifications: BotNotification[]) => {
    const { chatNotificationSound, chatNotifications } =
      useIdeStore.getState().settings;
    const shown = notifications.flatMap((notification) => {
      const bot = botOf(hostId, notification.botId);
      return bot && notification.urgency !== "low"
        ? [{ bot, notification }]
        : [];
    });
    if (shown.length === 0) return;
    const inFront = document.hasFocus();
    if (inFront || chatNotifications) {
      for (const { bot, notification } of shown.slice(-SHOWN_SINGLY)) {
        const { detail, headline } = describeBotNotification(
          notification,
          words,
        );
        const body = detail.trim().slice(0, BODY_MAX_LENGTH);
        if (inFront) {
          const id = `${TAG_PREFIX}${notification.id}`;
          toast(`${bot.name}: ${headline}`, {
            // An element, so a click on the toast itself does not dismiss it
            // the way a { label, onClick } action does.
            action: createElement(
              Button,
              {
                onClick: () => {
                  toast.dismiss(id);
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
        if (inFront) toast(text);
        else
          void desktopApi?.showNotification({
            body: text,
            chatId: "",
            silent: chatNotificationSound,
            title: words.bots,
          });
      }
    }
    if (chatNotificationSound) playNotificationSound();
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
    try {
      const mine = (summaryReads.get(hostId) ?? 0) + 1;
      summaryReads.set(hostId, mine);
      const summary = await apiClient.botNotificationSummary({}, { hostId });
      if (summaryReads.get(hostId) === mine && !stopped)
        useBotInbox.getState().setSummary(hostId, summary);
      if (desktopApi && !stopped) {
        const { notifications } = await apiClient.deliverBotNotifications(
          { botIds },
          { hostId },
        );
        // Claimed: shown even if this watcher stopped meanwhile, as no
        // other window will show them.
        show(hostId, notifications);
      }
      const pending = retries.get(hostId)?.timer;
      if (pending) clearTimeout(pending);
      retries.delete(hostId);
    } catch (error) {
      // An older Host has no inbox; one out of reach is read again later.
      console.warn(`[bots] Unable to read the inbox of host ${hostId}.`, error);
      read.delete(hostId);
      retry(hostId);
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
    const { botsByHost } = botCatalog.store.getState();
    const { hostVersions } = useBotInbox.getState();
    for (const [hostId, bots] of Object.entries(botsByHost)) {
      if (bots.length === 0) continue;
      const botIds = bots.map((bot) => bot.id).sort();
      // A Bot newly known may have notifications nobody could claim yet.
      const key = `${hostVersions[hostId] ?? 0}|${botIds.join(",")}`;
      if (read.get(hostId) === key) continue;
      read.set(hostId, key);
      void refresh(hostId, botIds);
    }
  }

  const stopBots = botCatalog.store.subscribe(sync);
  const stopInbox = useBotInbox.subscribe((state, previous) => {
    if (state.hostVersions !== previous.hostVersions) sync();
  });
  // A click on a desktop notification about a Bot's chat shows the Bot with
  // it (activity-notifications.ts leaves those chats to this). One of these
  // notifications marks itself read; another one about the chat marks
  // nothing.
  const stopClicks = desktopApi?.onNotificationClicked(({ chatId, tag }) => {
    const shown = tag ? shownByTag.get(tag) : undefined;
    if (shown) {
      shownByTag.delete(tag as string);
      void markBotNotificationsRead(shown.hostId, shown.botId, [
        shown.id,
      ]).catch(() => {});
    }
    const bot = shown
      ? botOf(shown.hostId, shown.botId)
      : (() => {
          const projectId = useIdeStore
            .getState()
            .chats.find((chat) => chat.id === chatId)?.projectId;
          return projectId ? botCatalog.byProject(projectId) : null;
        })();
    if (bot) openBotChat(bot, (shown ? shown.chatId : chatId) || null);
  });
  sync();

  return () => {
    stopped = true;
    stopBots();
    stopInbox();
    stopClicks?.();
    for (const { timer } of retries.values()) if (timer) clearTimeout(timer);
    retries.clear();
  };
};
