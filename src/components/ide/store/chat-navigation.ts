import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import type { StoreApi } from "zustand";
import { chatTurnOutcomes } from "../chat-turn-outcome";
import type { HostReach } from "./host-reach";
import type { IdeState } from "./ide-store-types";
import { commitWorkspaceRemoval } from "./project-runtime-state";
import { busyStandaloneProjectIds } from "./standalone-chat-actions";
import type { TerminalSessionOwner } from "./terminal-actions";
import * as workspace from "./workspace-document";

export interface ChatNavigation {
  /** A selection can supersede a visit even when it reselects the current view. */
  cancelChatVisit: (chatId?: string) => void;
  /** True only when this visit selected the Chat. History visits apply synchronously. */
  revealChat: (
    chatId: string,
    intent: workspace.ChatReveal,
  ) => Promise<boolean>;
}

const focusedChat = (state: IdeState) =>
  state.projects.find((project) => project.id === state.activeProjectId)?.ui
    .activeChatId;

/** Only the latest visit may change focus. Retire the visit, never the
 * connection attempt that other callers of Host reach may be sharing. */
export const createChatNavigation = (
  store: StoreApi<IdeState>,
  hosts: Pick<HostReach, "reach">,
  terminals: Pick<TerminalSessionOwner, "dropProject">,
): ChatNavigation => {
  let pending: { chatId: string; cancel: () => void } | undefined;
  const cancelChatVisit = (chatId?: string) => {
    if (!pending || (chatId !== undefined && pending.chatId !== chatId)) return;
    pending.cancel();
    pending = undefined;
  };
  return {
    cancelChatVisit,
    revealChat: async (chatId, intent) => {
      const initial = store.getState();
      const before = workspace.chatDestination(initial, chatId, intent);
      if (!before) return false;
      cancelChatVisit();
      if (
        intent === "standalone" &&
        before.project.id === initial.activeProjectId
      ) {
        initial.setActiveChatId(before.project.id, chatId);
        return true;
      }
      const hostId = getProjectHostId(before.project);
      if (intent !== "open" && (before.project.standalone || !before.open)) {
        const cancelled = Promise.withResolvers<false>();
        const visit = { chatId, cancel: () => cancelled.resolve(false) };
        pending = visit;
        const unsubscribe = store.subscribe((state, previous) => {
          if (
            state.activeProjectId !== previous.activeProjectId ||
            state.activeHostId !== previous.activeHostId ||
            (state.projects !== previous.projects &&
              focusedChat(state) !== focusedChat(previous)) ||
            (state.chats !== previous.chats &&
              !workspace.chatDestination(state, chatId, intent))
          ) {
            if (pending === visit) cancelChatVisit();
          }
        });
        try {
          const ready = await Promise.race([
            hosts.reach(hostId),
            cancelled.promise,
          ]);
          if (!ready || pending !== visit) return false;
        } finally {
          unsubscribe();
          if (pending === visit) pending = undefined;
        }
      }
      const state = store.getState();
      const target = workspace.chatDestination(state, chatId, intent);
      if (
        !target ||
        target.project.id !== before.project.id ||
        getProjectHostId(target.project) !== hostId
      )
        return false;
      const removal = workspace.revealChat(
        state,
        state.settings,
        target,
        busyStandaloneProjectIds(state),
      );
      void commitWorkspaceRemoval(store.setState, terminals, removal);
      if (
        intent === "standalone" ||
        (intent === "search" && target.project.standalone)
      ) {
        chatTurnOutcomes.seen([chatId]);
      } else {
        chatTurnOutcomes.seen(
          removal.doc.chats
            .filter((chat) => chat.projectId === target.project.id)
            .map((chat) => chat.id),
        );
      }
      return true;
    },
  };
};
