import { create } from "zustand";

/** What the Bot dialog shows: a new Bot, or one Bot's settings. */
export type BotDialogTarget =
  | { kind: "create" }
  | { kind: "settings"; botId: string; hostId: string };

interface BotDialogState {
  target: BotDialogTarget | null;
  setTarget: (target: BotDialogTarget | null) => void;
}

export const useBotDialog = create<BotDialogState>((set) => ({
  setTarget: (target) => set({ target }),
  target: null,
}));

/** Opens the dialog that creates a Bot. */
export const showCreateBotDialog = () => {
  useBotDialog.getState().setTarget({ kind: "create" });
};

/** Opens one Bot's settings. */
export const showBotSettings = (hostId: string, botId: string) => {
  useBotDialog.getState().setTarget({ botId, hostId, kind: "settings" });
};
