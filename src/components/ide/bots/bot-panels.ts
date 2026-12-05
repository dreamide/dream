/**
 * A Bot's profile, the right-panel view only a bot project has (GLOSSARY.md,
 * Bot): its activity, schedules, memory and settings, one tab each.
 * Whatever opens it (its right rail, the Bots sidebar, a notification), the
 * Bot is shown first and its profile opens beside its chat on the tab asked
 * for, else the one it showed last.
 */
import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { useIdeStore } from "../ide-store";
import { botCatalog } from "./bot-catalog";

/** A tab of a Bot's profile. */
export type BotProfileTab = "activity" | "schedules" | "memory" | "settings";

export const BOT_PROFILE_TABS: readonly BotProfileTab[] = [
  "activity",
  "schedules",
  "memory",
  "settings",
];

interface BotProfileState {
  /** The tab each Bot's profile shows, by `host:bot`. */
  tabs: Record<string, BotProfileTab>;
  setTab: (hostId: string, botId: string, tab: BotProfileTab) => void;
}

export const botProfileKey = (hostId: string, botId: string) =>
  `${hostId}:${botId}`;

export const useBotProfile = create<BotProfileState>((set) => ({
  setTab: (hostId, botId, tab) =>
    set((state) => {
      const key = botProfileKey(hostId, botId);
      return state.tabs[key] === tab
        ? state
        : { tabs: { ...state.tabs, [key]: tab } };
    }),
  tabs: {},
}));

/** The tab a Bot's profile shows: its activity until another is chosen. */
export const useBotProfileTab = (hostId: string, botId: string) =>
  useBotProfile(
    (state) => state.tabs[botProfileKey(hostId, botId)] ?? "activity",
  );

/**
 * Shows the Bot `botId` on `hostId` with its profile open, on `tab` when
 * one is given. False when this window does not know the Bot or cannot
 * show it (its Host cannot be reached).
 */
export const showBotProfile = async (
  hostId: string,
  botId: string,
  tab?: BotProfileTab,
): Promise<boolean> => {
  const bot = botCatalog
    .all()
    .find((item) => item.hostId === hostId && item.id === botId);
  if (!bot) return false;
  if (tab) useBotProfile.getState().setTab(hostId, botId, tab);
  const store = useIdeStore.getState();
  if (!(await store.showBot(bot.projectId))) return false;
  const shown = useIdeStore.getState();
  shown.showRightPanelView(bot.projectId, "botProfile");
  // The profile is in the workspace, which Settings covers.
  shown.setSettingsOpen(false);
  return true;
};

/** `showBotProfile`, with a toast when the Bot cannot be shown. */
export const useShowBotProfile = () => {
  const t = useTranslations("bots");
  return useCallback(
    (hostId: string, botId: string, tab?: BotProfileTab) => {
      void showBotProfile(hostId, botId, tab).then((shown) => {
        if (!shown) toast.error(t("unableToShow"));
      });
    },
    [t],
  );
};
