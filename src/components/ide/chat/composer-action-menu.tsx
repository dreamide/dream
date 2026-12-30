import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useCallback, useRef } from "react";
import {
  PromptInputActionAddAttachments,
  PromptInputActionMenu,
  PromptInputActionMenuContent,
  PromptInputActionMenuTrigger,
  PromptInputTools,
} from "@/components/ai-elements/prompt-input";
import { ChatComposerInsertContext } from "./chat-composer-insert-context";

/** The + menu before the text of a box that sends to a chat. */
export const ComposerActionMenu = ({
  children,
  onInsert,
  textareaRef,
}: {
  /** Items after "Add photos & files". */
  children?: ReactNode;
  /** Adds an item's text to the box. */
  onInsert: (text: string) => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) => {
  const t = useTranslations("chat");
  // Set when an item inserted text, so closing the menu lands the caret at
  // the end of the text instead of back on the + button.
  const focusTextOnCloseRef = useRef(false);
  const insert = useCallback(
    (text: string) => {
      onInsert(text);
      focusTextOnCloseRef.current = true;
    },
    [onInsert],
  );
  const resolveFinalFocus = useCallback(() => {
    if (!focusTextOnCloseRef.current) return true;
    focusTextOnCloseRef.current = false;
    const textarea = textareaRef.current;
    requestAnimationFrame(() => {
      textarea?.setSelectionRange(textarea.value.length, textarea.value.length);
    });
    return textarea;
  }, [textareaRef]);

  return (
    <PromptInputTools className="shrink-0 pl-2">
      <PromptInputActionMenu>
        <PromptInputActionMenuTrigger
          className="text-muted-foreground hover:text-foreground"
          tooltip={t("attachFile")}
        />
        <PromptInputActionMenuContent finalFocus={resolveFinalFocus} side="top">
          <PromptInputActionAddAttachments />
          <ChatComposerInsertContext value={insert}>
            {children}
          </ChatComposerInsertContext>
        </PromptInputActionMenuContent>
      </PromptInputActionMenu>
    </PromptInputTools>
  );
};
