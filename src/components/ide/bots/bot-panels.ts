/**
 * Opening a Bot's right-panel views (GLOSSARY.md, Bot): activity, schedules
 * and memory, each an item on its right rail. Whatever opens one (a
 * notification) shows the Bot first and opens its right panel on the
 * requested view.
 */
import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { toast } from "sonner";
import type { BotPanelView } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { botCatalog } from "./bot-catalog";

export const BOT_PANEL_VIEWS: readonly BotPanelView[] = [
  "botActivity",
  "botSchedules",
  "botIdentity",
];

/**
 * Shows the Bot `botId` on `hostId` with its right panel open on `view`
 * (activity by default). False when this window does not know the Bot or
 * cannot show it (its Host cannot be reached).
 */
export const showBotPanel = async (
  hostId: string,
  botId: string,
  view: BotPanelView = "botActivity",
): Promise<boolean> => {
  const bot = botCatalog
    .all()
    .find((item) => item.hostId === hostId && item.id === botId);
  if (!bot) return false;
  const store = useIdeStore.getState();
  if (!(await store.showBot(bot.projectId))) return false;
  const shown = useIdeStore.getState();
  shown.showRightPanelView(bot.projectId, view);
  // The panel is in the workspace, which Settings covers.
  shown.setSettingsOpen(false);
  return true;
};

/** `showBotPanel`, with a toast when the Bot cannot be shown. */
export const useShowBotPanel = () => {
  const t = useTranslations("bots");
  return useCallback(
    (hostId: string, botId: string, view?: BotPanelView) => {
      void showBotPanel(hostId, botId, view).then((shown) => {
        if (!shown) toast.error(t("unableToShow"));
      });
    },
    [t],
  );
};
