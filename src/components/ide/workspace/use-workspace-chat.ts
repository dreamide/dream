import { type RefObject, useCallback, useEffect } from "react";
import type { ProjectConfig } from "@/types/ide";
import { chatDrafts } from "../chat/chat-drafts";
import { mentionFile } from "../chat/composer-draft";
import { useIdeStore } from "../ide-store";
import { useShortcut } from "../shortcuts/shortcuts";

/**
 * The one chat a workspace shows beside its own files: there is always one
 * while the workspace is on screen, and its shortcuts and file mentions go to
 * its composer. `rootRef` is the workspace's element.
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

  useEffect(() => {
    if (active && !activeChatId) addChat(project.id);
  }, [active, activeChatId, addChat, project.id]);

  const focusComposer = useCallback(() => {
    showChat?.();
    // After the draft has rendered, so the caret lands behind it.
    requestAnimationFrame(() => {
      const textarea = rootRef.current?.querySelector<HTMLTextAreaElement>(
        'textarea[name="message"]:not(:disabled):not([inert] *)',
      );
      textarea?.focus();
      textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    });
  }, [rootRef, showChat]);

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

  useShortcut(
    "newChat",
    () => {
      showChat?.();
      addChat(project.id);
    },
    active,
  );
  useShortcut("focusChatInput", focusComposer, active);

  return { focusComposer, mentionInChat, ui };
};
