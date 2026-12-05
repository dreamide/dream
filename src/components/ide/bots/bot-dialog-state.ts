import { create } from "zustand";

/** What the Bot dialog shows: a new Bot. A Bot's settings are its profile's. */
export type BotDialogTarget = { kind: "create" };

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
