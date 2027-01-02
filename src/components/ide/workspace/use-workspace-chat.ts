import { type RefObject, useCallback, useEffect } from "react";
import type { ProjectConfig } from "@/types/ide";
import { chatDrafts } from "../chat/chat-drafts";
import { mentionFile } from "../chat/composer-draft";
import { useIdeStore } from "../ide-store";
import { isStandaloneChatProject } from "../project-kind";
import { useShortcut } from "../shortcuts/shortcuts";
import { useStartStandaloneChat } from "../standalone-chats";

/**
 * Shortcuts and file mentions target the selected chat column. A standalone
 * chat always gets a new folder when starting another conversation.
 */
export const useWorkspaceChat = (
  project: ProjectConfig,
  active: boolean,
  rootRef: RefObject<HTMLElement | null>,
  showChat?: () => void,
) => {
  const ui = useIdeStore(
    (s) => s.projects.find((item) => item.id === project.id)?.ui ?? project.ui,
  );
  const { activeChatId } = ui;
  const addChat = useIdeStore((s) => s.addChat);
  const startStandaloneChat = useStartStandaloneChat();
  const standalone = isStandaloneChatProject(project);
  const newChat = useCallback(() => {
    if (standalone) {
      void startStandaloneChat();
      return;
    }
    showChat?.();
    addChat(project.id);
  }, [addChat, project.id, showChat, standalone, startStandaloneChat]);

  useEffect(() => {
    if (active && !activeChatId) addChat(project.id);
  }, [active, activeChatId, addChat, project.id]);

  const focusComposer = useCallback(() => {
    showChat?.();
    if (ui.chatHistoryPanelOpen)
      useIdeStore.getState().setProjectChatHistoryPanelOpen(project.id, false);
    // After the draft has rendered, so the caret lands behind it.
    requestAnimationFrame(() => {
      const root = rootRef.current;
      const column = activeChatId
        ? root?.querySelector(`[data-chat-id="${CSS.escape(activeChatId)}"]`)
        : null;
      const textarea = (column ?? root)?.querySelector<HTMLTextAreaElement>(
        'textarea[name="message"]:not(:disabled):not([inert] *)',
      );
      textarea?.focus();
      textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    });
  }, [activeChatId, project.id, rootRef, showChat, ui.chatHistoryPanelOpen]);

  /** Mentions a file in the chat's message. */
  const mentionInChat = useCallback(
    (file: string) => {
      if (!activeChatId) return;
      chatDrafts.set(
        activeChatId,
        mentionFile(chatDrafts.get(activeChatId), file),
      );
      focusComposer();
    },
    [activeChatId, focusComposer],
  );

  useShortcut("newChat", newChat, active);
  useShortcut("focusChatInput", focusComposer, active);

  return { focusComposer, mentionInChat, newChat, ui };
};
