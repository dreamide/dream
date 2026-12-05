import { create } from "zustand";

interface BotSchedulesState {
  /** Bumped when a Host says a Bot's schedules or runs changed, by `host:bot`. */
  versions: Record<string, number>;
  /** Bumped when a Host's events may have been missed, by host. */
  resets: Record<string, number>;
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
    set((state) => ({
      resets: { ...state.resets, [hostId]: (state.resets[hostId] ?? 0) + 1 },
    })),
  resets: {},
  versions: {},
}));

/**
 * What a Bot's schedules and runs were last said to be, as one value that
 * moves whenever they may have changed: its own changes, or its Host's.
 */
export const botSchedulesVersionOf = (
  state: Pick<BotSchedulesState, "resets" | "versions">,
  hostId: string,
  botId: string,
) =>
  `${state.versions[botSchedulesKey(hostId, botId)] ?? 0}:${state.resets[hostId] ?? 0}`;

/** A Bot's `botSchedulesVersionOf`, for the views that list them. */
export const useBotSchedulesVersion = (hostId: string, botId: string) =>
  useBotSchedulesState((state) => botSchedulesVersionOf(state, hostId, botId));
