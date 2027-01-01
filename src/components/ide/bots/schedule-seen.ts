import { useEffect } from "react";
import { apiClient } from "@/lib/api-client";
import type { ChatConfig } from "@/types/ide";

/**
 * Tells the Host the user has a chat a schedule started in front of them:
 * the Host keeps its unread mark, for turns that ended with no window open.
 */
export const useScheduleChatSeen = (chat: ChatConfig, shown: boolean) => {
  const unread = Boolean(chat.schedule?.unread);
  useEffect(() => {
    if (!shown || !unread) return;
    apiClient.chatSeen({ chatId: chat.id }).catch((error) => {
      console.warn("Unable to mark a chat as read.", error);
    });
  }, [chat.id, shown, unread]);
};
