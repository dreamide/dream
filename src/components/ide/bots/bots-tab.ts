// The Bots tab's side of Bots (GLOSSARY.md, Bot): it stands for the shown
// Bot's Project, as the Chats tab does for the shown standalone chat's.
import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { toast } from "sonner";
import { useIdeStore } from "../ide-store";
import { shownBotProject } from "../project-kind";
import { isHostReady } from "../store/host-reach";
import { botCatalog } from "./bot-catalog";
import { showCreateBotDialog } from "./bot-dialog-state";

/** The Bots tab's id in the tab strip. */
export const BOTS_TAB_ID = "bots";

/**
 * What opening the Bots shows: the shown Bot, else the first Bot on a ready
 * Host, else the dialog that creates one, so a Host that is away never
 * keeps the user from the Bots on the others or from creating one.
 */
export const useOpenBots = () => {
  const t = useTranslations("bots");
  return useCallback(async () => {
    const state = useIdeStore.getState();
    const open = shownBotProject(state.projects, state.activeProjectId);
    if (open) {
      state.setActiveProjectId(open.id);
      return;
    }
    const first = botCatalog
      .all()
      .find((bot) => isHostReady(state, bot.hostId));
    if (!first) {
      showCreateBotDialog();
      return;
    }
    if (!(await state.showBot(first.projectId))) toast.error(t("unableToShow"));
  }, [t]);
};
