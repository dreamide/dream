import { create } from "zustand";

/** The Bot whose schedules or runs the Schedules dialog shows. */
export interface BotSchedulesTarget {
  hostId: string;
  botId: string;
  view?: "schedules" | "history";
}

interface BotSchedulesState {
  target: BotSchedulesTarget | null;
  /** Bumped when a Host says a Bot's schedules or runs changed, by `host:bot`. */
  versions: Record<string, number>;
  setTarget: (target: BotSchedulesTarget | null) => void;
  changed: (hostId: string, botId: string) => void;
  /** A Host's events may have been missed: everything from it is re-read. */
  hostReset: (hostId: string) => void;
}

export const botSchedulesKey = (hostId: string, botId: string) =>
  `${hostId}:${botId}`;

export const useBotSchedulesState = create<BotSchedulesState>((set) => ({
  changed: (hostId, botId) =>
    set((state) => {
      const key = botSchedulesKey(hostId, botId);
      return {
        versions: { ...state.versions, [key]: (state.versions[key] ?? 0) + 1 },
      };
    }),
  hostReset: (hostId) =>
    set((state) => {
      const versions = { ...state.versions };
      const keys = Object.keys(versions).filter((key) =>
        key.startsWith(`${hostId}:`),
      );
      if (state.target?.hostId === hostId) {
        keys.push(botSchedulesKey(hostId, state.target.botId));
      }
      for (const key of new Set(keys)) versions[key] = (versions[key] ?? 0) + 1;
      return { versions };
    }),
  setTarget: (target) => set({ target }),
  target: null,
  versions: {},
}));

/** Opens one Bot's schedules, or its run history. */
export const showBotSchedules = (
  hostId: string,
  botId: string,
  view: BotSchedulesTarget["view"] = "schedules",
) => {
  useBotSchedulesState.getState().setTarget({ botId, hostId, view });
};
