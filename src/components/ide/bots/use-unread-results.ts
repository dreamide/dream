import { useMemo } from "react";
import type { ChatConfig } from "@/types/ide";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { useIdeStore } from "../ide-store";
import { botTimeline } from "./bot-timeline";

/** Whether a chat has news: seen by this window, or kept by the Host. */
export const useIsUnread = () => {
  const unread = useChatTurnOutcomes((s) => s.unread);
  return (chat: ChatConfig) =>
    Boolean(unread[chat.id] || chat.schedule?.unread);
};

/** These bots' unread chats, in the order their timeline lists them. */
export const useUnreadResults = (botIds: string[]) => {
  const chats = useIdeStore((s) => s.chats);
  const isUnread = useIsUnread();
  const key = botIds.join("\n");
  const listed = useMemo(
    () => botTimeline(chats, new Set(key.split("\n"))).chats,
    [chats, key],
  );
  return listed.filter(isUnread);
};
