/**
 * What a Bot is doing, for its row and its tab: read from Chat activity and
 * Chat turn outcome across its chats, and from whether its Host is here.
 */
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { ChatConfig } from "@/types/ide";
import {
  type ChatActivityState,
  isChatRunning,
  isChatWaitingOnUser,
  selectChatActivity,
} from "../chat-activity";
import { type ChatTurn, useChatTurnOutcomes } from "../chat-turn-outcome";
import { useIdeStore } from "../ide-store";
import { isHostReady } from "../store/host-reach";
import type { HostBot } from "./bot-catalog";

export type BotStatus = "away" | "waiting" | "working" | "failed" | "idle";

/**
 * Away when its Host is not ready (the Chat submission rule); else waiting on its user, working,
 * or failed when its most recent turn failed; else idle.
 */
export const botStatusOf = (
  bot: Pick<HostBot, "hostId" | "projectId">,
  {
    activity,
    chats,
    hostReady,
    turns,
  }: {
    activity: ChatActivityState;
    chats: ChatConfig[];
    hostReady: boolean;
    turns: Record<string, ChatTurn>;
  },
): BotStatus => {
  if (!hostReady) return "away";
  const own = chats.filter(
    (chat) => chat.projectId === bot.projectId && chat.deletedAt === null,
  );
  if (own.some((chat) => isChatWaitingOnUser(activity, chat.id))) {
    return "waiting";
  }
  if (own.some((chat) => isChatRunning(activity, chat.id))) return "working";
  let latest: ChatTurn | undefined;
  for (const chat of own) {
    const turn = turns[chat.id];
    if (turn && (!latest || turn.updatedAt > latest.updatedAt)) latest = turn;
  }
  return latest?.status === "failed" ? "failed" : "idle";
};

/** Each Bot's status, by Bot id. */
export const useBotStatuses = (bots: HostBot[]): Map<string, BotStatus> => {
  const activity = useIdeStore(useShallow(selectChatActivity));
  const chats = useIdeStore((state) => state.chats);
  const hosts = useIdeStore((state) => state.hosts);
  const stateHydrated = useIdeStore((state) => state.stateHydrated);
  const home = useConnectionState(LOCAL_HOST_ID);
  const turns = useChatTurnOutcomes((state) => state.turns);
  return useMemo(
    () =>
      new Map(
        bots.map((bot) => [
          bot.id,
          botStatusOf(bot, {
            activity,
            chats,
            hostReady: isHostReady({ hosts, stateHydrated }, bot.hostId, home),
            turns,
          }),
        ]),
      ),
    [activity, bots, chats, home, hosts, stateHydrated, turns],
  );
};
