import { useEffect, useMemo, useState } from "react";
import type { ChatConfig } from "@/types/ide";
import { CHAT_KEEP_ALIVE_LIMIT } from "./constants";

/**
 * The chat panels a project keeps mounted: the active one, plus a few recent
 * ones so switching back is instant. Purely a rendering concern — a chat keeps
 * streaming in the chat runtime whether or not its panel is mounted.
 */
export const useMountedProjectChats = ({
  activeChatId,
  chats,
  projectId,
}: {
  activeChatId: string | null;
  chats: ChatConfig[];
  projectId: string;
}) => {
  const [recentMountedChatIds, setRecentMountedChatIds] = useState<string[]>(
    [],
  );

  useEffect(() => {
    if (!activeChatId) {
      return;
    }

    setRecentMountedChatIds((current) => [
      activeChatId,
      ...current
        .filter((chatId) => chatId !== activeChatId)
        .slice(0, CHAT_KEEP_ALIVE_LIMIT - 1),
    ]);
  }, [activeChatId]);

  return useMemo(() => {
    const mountedChatIds = new Set<string>();
    const projectChats = chats.filter(
      (chat) => chat.projectId === projectId && chat.deletedAt === null,
    );
    const projectChatsById = new Map(
      projectChats.map((chat) => [chat.id, chat]),
    );
    const nextChats = [] as typeof chats;

    if (activeChatId) {
      const activeMountedChat = projectChatsById.get(activeChatId);
      if (activeMountedChat) {
        mountedChatIds.add(activeMountedChat.id);
        nextChats.push(activeMountedChat);
      }
    }

    for (const chatId of recentMountedChatIds) {
      if (
        mountedChatIds.size >= CHAT_KEEP_ALIVE_LIMIT ||
        mountedChatIds.has(chatId)
      ) {
        continue;
      }

      const recentChat = projectChatsById.get(chatId);
      if (!recentChat) {
        continue;
      }

      mountedChatIds.add(recentChat.id);
      nextChats.push(recentChat);
    }

    return nextChats;
  }, [activeChatId, chats, projectId, recentMountedChatIds]);
};
