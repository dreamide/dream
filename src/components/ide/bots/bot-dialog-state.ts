import { create } from "zustand";
import type { HostBot } from "./bot-catalog";

/** What the Bot dialog shows: creating a Bot or editing an existing one. */
export type BotDialogTarget =
  | { kind: "create" }
  | { kind: "edit"; bot: HostBot };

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

/** Opens the dialog that edits an existing Bot's settings. */
export const showEditBotDialog = (bot: HostBot) => {
  useBotDialog.getState().setTarget({ bot, kind: "edit" });
};
