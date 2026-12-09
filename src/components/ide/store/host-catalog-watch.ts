/**
 * Listening to one host's catalog events and applying them to the store:
 * changes another window or the host itself made, transcripts it saved,
 * turns starting and ending. This window's own changes come back as echoes
 * and are skipped. A `reset` (the host restarted, or this window was away
 * too long) re-reads the host's catalog, after hydration if it comes first.
 */

import { readAgentTurnEnding } from "@dream/protocol/agent-turn-contract.js";
import { getCatalogEventsClient } from "@/lib/catalog-events";
import type { ChatQueues } from "@/lib/chat-queue";
import { CLIENT_ID } from "@/lib/client-id";
import { botStore } from "../bots/bot-store";
import type { CatalogChanges, HostCatalog } from "./catalog-actions";
import type { FollowedStore } from "./host-reach";

/** What the watcher applies events through (store/catalog-actions.ts). */
export type CatalogEventTarget = Pick<
  HostCatalog,
  "applyCatalogChanges" | "setHostChatAwaitingApproval" | "setHostTurnRunning"
>;

export const watchHostCatalog = (
  hostId: string,
  store: FollowedStore,
  catalog: CatalogEventTarget,
  queues: Pick<ChatQueues, "refresh" | "refreshHost">,
) => {
  const client = getCatalogEventsClient(hostId);

  let stopWaiting: (() => void) | null = null;
  const reload = () => {
    queues.refreshHost(hostId);
    if (store.getState().stateHydrated) {
      void store
        .getState()
        .refreshHostCatalog(hostId)
        .catch((error: unknown) => {
          console.warn(
            `Unable to refresh the catalog of host ${hostId}.`,
            error,
          );
        });
      return;
    }
    if (stopWaiting) return;
    stopWaiting = store.subscribe((state) => {
      if (!state.stateHydrated) return;
      stopWaiting?.();
      stopWaiting = null;
      void state.refreshHostCatalog(hostId).catch((error: unknown) => {
        console.warn(`Unable to refresh the catalog of host ${hostId}.`, error);
      });
    });
  };

  // A queue change in a Bot's chat may be one of its runs going on or
  // ending: its run history is read again.
  const botRunsMayHaveChanged = (chatIds: unknown[]) => {
    const { chats } = store.getState();
    const botIds = new Set<string>();
    for (const chatId of chatIds) {
      const projectId = chats.find((chat) => chat.id === chatId)?.projectId;
      const bot = projectId ? botStore.byProject(projectId) : null;
      if (bot?.hostId === hostId) botIds.add(bot.id);
    }
    for (const botId of botIds) {
      botStore.schedulesChanged(hostId, botId);
    }
  };

  const removeEvents = client.onEvent((event) => {
    if (event.origin === CLIENT_ID) return;
    if (event.kind === "queue" && Array.isArray(event.chatIds)) {
      for (const chatId of event.chatIds) {
        if (typeof chatId === "string") void queues.refresh(chatId, hostId);
      }
      botRunsMayHaveChanged(event.chatIds);
      return;
    }
    const state = store.getState();
    if (event.kind === "queue" && typeof event.chatId === "string") {
      // Older Hosts send only the changed Chat.
      void queues.refresh(event.chatId, hostId);
      const parentId = state.chats.find(
        (chat) => chat.id === event.chatId,
      )?.delegatedByChatId;
      if (parentId) void queues.refresh(parentId, hostId);
      return;
    }
    if (event.kind === "changes") {
      catalog.applyCatalogChanges(event as CatalogChanges, hostId);
    } else if (
      event.kind === "transcript" &&
      typeof event.chatId === "string"
    ) {
      void state.applyCatalogTranscript(event.chatId, {
        ...(typeof event.messageCount === "number"
          ? { messageCount: event.messageCount }
          : {}),
      });
    } else if (event.kind === "turn" && typeof event.chatId === "string") {
      catalog.setHostTurnRunning(
        hostId,
        event.chatId,
        event.running === true,
        readAgentTurnEnding(event.ending),
      );
    } else if (event.kind === "bots") {
      botStore.apply(hostId, {
        bots: event.bots,
        removedBotIds: event.removedBotIds,
      });
    } else if (
      event.kind === "botSchedules" &&
      typeof event.botId === "string"
    ) {
      botStore.schedulesChanged(hostId, event.botId);
      // A run fired or went: the chats that are runs' are read again.
      botStore.inboxChanged(hostId, event.botId);
    } else if (
      event.kind === "botNotifications" &&
      typeof event.botId === "string"
    ) {
      botStore.inboxChanged(hostId, event.botId);
      // A run that notified has a new mark in its history.
      botStore.schedulesChanged(hostId, event.botId);
    } else if (event.kind === "approval" && typeof event.chatId === "string") {
      catalog.setHostChatAwaitingApproval(
        hostId,
        event.chatId,
        event.awaiting === true,
      );
    }
  });
  const removeResets = client.onReset(() => {
    botStore.hostReset(hostId);
    reload();
  });

  return () => {
    removeEvents();
    removeResets();
    stopWaiting?.();
  };
};
