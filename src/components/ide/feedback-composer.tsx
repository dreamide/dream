import { useTranslations } from "next-intl";
import { type ReactNode, type RefObject, useId, useState } from "react";
import { PromptInputSubmit } from "@/components/ai-elements/prompt-input-controls";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { type ChatSubmission, sendChatMessage } from "./chat/chat-submission";
import { chatAcceptsMessage } from "./chat-activity";
import { getFirstActiveDiffChatId } from "./diff-feedback";
import { resolveFeedbackChatId } from "./feedback-chat";
import { useIdeStore } from "./ide-store";

export function FeedbackComposer({
  children,
  projectId,
  commentInput,
  label,
  sendLabel,
  buildMessage,
  onClose,
  className,
  flush = false,
}: {
  children?: ReactNode;
  projectId: string;
  commentInput: RefObject<HTMLTextAreaElement | null>;
  label: string;
  sendLabel: string;
  buildMessage: (comment: string) => ChatSubmission;
  onClose: () => void;
  className?: string;
  flush?: boolean;
}) {
  const browserT = useTranslations("browser");
  const chatT = useTranslations("chat");
  const toggleId = useId();
  const [comment, setComment] = useState("");
  const [newChat, setNewChat] = useState(false);
  const [createdChatId, setCreatedChatId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const allChats = useIdeStore((s) => s.chats);
  const project = useIdeStore((s) =>
    s.projects.find((p) => p.id === projectId),
  );
  const destination = newChat
    ? (createdChatId ?? "new")
    : getFirstActiveDiffChatId(project, allChats);
  const busy = useIdeStore((s) =>
    destination && destination !== "new"
      ? !chatAcceptsMessage(s, destination)
      : false,
  );
  const canSend = !!comment.trim() && !!destination && !busy;

  const submit = () => {
    if (!canSend) return;
    setError(null);
    try {
      const message = buildMessage(comment);
      const target = resolveFeedbackChatId({
        projectId,
        newChat,
        createdChatId,
      });
      if (target.created) setCreatedChatId(target.chatId);
      // The chat owns delivery failures and restores unsent feedback to its draft.
      void sendChatMessage(target.chatId, message, { origin: "feedback" });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : chatT("sendFailed"));
    }
  };
  return (
    <form
      aria-label={label}
      className={cn("font-sans text-sm text-foreground", className)}
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        if (
          event.key === "Enter" &&
          !event.shiftKey &&
          (event.target === commentInput.current ||
            event.metaKey ||
            event.ctrlKey)
        ) {
          event.preventDefault();
          event.stopPropagation();
          submit();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {children}
      <div
        className={cn(
          "flex items-end gap-1 overflow-hidden rounded-lg border border-surface-300 bg-background py-1.5 dark:border-surface-700",
          flush && "relative z-10 -mx-px -mt-px w-[calc(100%+2px)]",
        )}
      >
        <Textarea
          aria-label={chatT("message")}
          className={cn(
            "min-h-0 min-w-0 flex-1 resize-none rounded-none border-none bg-transparent px-3 py-2 text-sm shadow-none caret-foreground focus-visible:ring-0 selection:bg-foreground/20 selection:text-foreground dark:bg-transparent",
            flush ? "max-h-48" : "max-h-40",
          )}
          onChange={(event) => setComment(event.target.value)}
          placeholder={chatT("askAnything")}
          ref={commentInput}
          rows={1}
          value={comment}
        />
        <div className="flex shrink-0 items-center self-end pr-2 pb-0.5">
          <PromptInputSubmit
            aria-label={sendLabel}
            className="size-8 rounded-md bg-surface-900 text-surface-50 hover:bg-surface-800 dark:bg-surface-200 dark:text-surface-900 dark:hover:bg-surface-300"
            disabled={!canSend}
            title={busy ? browserT("feedbackChatBusy") : sendLabel}
          />
        </div>
      </div>
      {error ? (
        <p
          className={cn(
            "pt-2 text-destructive text-xs",
            flush ? "px-3" : "px-1",
          )}
          role="alert"
        >
          {error}
        </p>
      ) : null}
      <div
        className={cn(
          "flex items-center gap-1",
          flush ? "px-3 py-1.5" : "px-1 pt-1.5",
        )}
      >
        <label
          className="flex h-7 cursor-pointer items-center gap-2 font-medium text-muted-foreground text-xs"
          htmlFor={toggleId}
        >
          <Switch
            checked={newChat}
            id={toggleId}
            onCheckedChange={(checked) => {
              setNewChat(checked);
              setError(null);
            }}
            size="sm"
          />
          {browserT("feedbackNewChat")}
        </label>
      </div>
    </form>
  );
}
