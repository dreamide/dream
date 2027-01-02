/**
 * What the Bots view shows while no bot's chat is open: every bot's results,
 * one bot's, or the page that makes a bot. Opening a chat selects its
 * Project, as anywhere else, so this is the view's empty selection.
 */
import { create } from "zustand";
import { useIdeStore } from "../ide-store";

interface BotsView {
  /** The bot whose results are listed; null for every bot's. */
  botId: string | null;
  creating: boolean;
}

export const useBotsView = create<BotsView>(() => ({
  botId: null,
  creating: false,
}));

const show = (view: Partial<BotsView>) => {
  useBotsView.setState(view);
  useIdeStore.getState().setActiveProjectId(null);
  useIdeStore.setState({ appView: "bots" });
};

export const showBotResults = (botId: string | null) =>
  show({ botId, creating: false });

export const showCreateBot = () => show({ creating: true });

/** Leaves the page that makes a bot for the results it was opened from. */
export const openBotsView = () => show({ creating: false });
