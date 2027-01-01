import type { FileUIPart } from "ai";
import { useTranslations } from "next-intl";
import { type RefObject, useCallback, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import {
  PromptInput,
  PromptInputBody,
  PromptInputSubmit,
  PromptInputTextarea,
} from "@/components/ai-elements/prompt-input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { isRunInTranscript, visibleQueueRuns } from "@/lib/chat-queue";
import { cn } from "@/lib/utils";
import { PromptAttachments } from "../chat";
import {
  COMPOSER_INPUT_CLASS_NAME,
  COMPOSER_SUBMIT_CLASS_NAME,
} from "../chat/chat-constants";
import { appendDraftText } from "../chat/chat-drafts";
import { useLiveTranscript } from "../chat/chat-panel-hooks";
import { getChatSession, stopChatTurn } from "../chat/chat-runtime";
import { sendChatMessage } from "../chat/chat-submission";
import { ComposerActionMenu } from "../chat/composer-action-menu";
import { isChatRunning, isChatWaitingOnUser } from "../chat-activity";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { chatQueues, useIdeStore } from "../ide-store";
import { RunSavedPromptSubmenu } from "../saved-prompts/run-saved-prompt-submenu";
import {
  type ImageEditProgress,
  readImageEditProgress,
} from "./image-edit-progress";

/** How an edit's message starts: with a mention of its image. */
const mentionOf = (file: string) => `@${file} `;

export type ImageEditState = {
  /** The last edit, of any version of this image; null when there is none. */
  edit: ImageEditProgress | null;
  /** It is being made. */
  running: boolean;
  /** Its chat waits for an approval or an answer. */
  waiting: boolean;
  /** An edit waits for the chat's current turn. */
  queued: boolean;
};

/** What the chat is doing about an image whose versions are `files`. */
export const useImageEditState = ({
  active,
  chatId,
  files,
}: {
  active: boolean;
  chatId: string;
  files: readonly string[];
}): ImageEditState => {
  const { messages, status } = useLiveTranscript({ chatId, visible: active });
  const working = useIdeStore(
    (s) => Boolean(s.sendingChatIds[chatId]) || isChatRunning(s, chatId),
  );
  const waiting = useIdeStore((s) => isChatWaitingOnUser(s, chatId));
  const queue = useStore(chatQueues.views, (views) => views.get(chatId)?.queue);
  const last = useMemo(() => readImageEditProgress(messages), [messages]);
  const edit = last && files.includes(last.file) ? last : null;
  const running =
    edit !== null &&
    (working || status === "submitted" || status === "streaming");
  return {
    edit,
    queued: visibleQueueRuns(queue?.runs ?? []).some(
      (run) =>
        run.status === "queued" &&
        !isRunInTranscript(run, messages) &&
        files.some((file) => run.text.startsWith(mentionOf(file))),
    ),
    running,
    waiting: running && waiting,
  };
};

/** Asks for a change to `file`, as a message to the chat beside it. */
export const ImageEditor = ({
  chatId,
  file,
  inputRef,
  onOpenChat,
  projectId,
  state: { edit, queued, running, waiting },
}: {
  chatId: string;
  file: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  /** Goes to the chat, for what only it can answer. */
  onOpenChat: () => void;
  projectId: string;
  state: ImageEditState;
}) => {
  const t = useTranslations("imagine");
  const common = useTranslations("common");
  const turnError = useChatTurnOutcomes((s) => s.errors[chatId] ?? null);
  const [text, setText] = useState("");
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const insert = useCallback(
    (added: string) => setText((current) => appendDraftText(current, added)),
    [],
  );

  /** Whether the chat took the change. What it did not take is put back. */
  const send = async (asked: string, files: FileUIPart[] = []) => {
    const prompt = asked.trim();
    if (!prompt || sendingRef.current) return false;
    sendingRef.current = true;
    setSendError(null);
    setSending(true);
    setText((current) => (current === asked ? "" : current));
    const separator = file.lastIndexOf("/");
    const result = await sendChatMessage(
      chatId,
      {
        files,
        imageEdit: { file, prompt },
        references: [
          {
            kind: "file",
            name: file.slice(separator + 1),
            parentPath: file.slice(0, Math.max(separator, 0)),
            path: file,
          },
        ],
        text: `${mentionOf(file)}${prompt}`,
      },
      { origin: "image-edit" },
    );
    sendingRef.current = false;
    setSending(false);
    if (result.status === "sent") return true;
    setSendError(result.status === "failed" ? result.error : result.message);
    // Not over what was typed since.
    setText((current) => current || asked);
    return false;
  };

  const stop = () => {
    // The turn runs on the Host: stop it there, then stop following.
    stopChatTurn(chatId);
    void getChatSession(chatId).chat.stop();
  };

  const failed = edit && !running && edit.made.length === 0;
  const stoppable = running && !text.trim();
  const problem =
    sendError ?? (failed ? (edit.error ?? turnError ?? edit.reply) : null);
  const progress = waiting
    ? t("editWaiting")
    : running || sending
      ? t("editing")
      : queued
        ? t("editQueued")
        : null;

  return (
    <div className="flex shrink-0 flex-col gap-2 px-4 pt-3 pb-2">
      {progress ? (
        <div className="flex items-center gap-2 text-muted-foreground text-xs">
          <Spinner className="size-3.5" />
          <p role="status">{progress}</p>
          {waiting ? (
            <Button onClick={onOpenChat} size="xs" variant="outline">
              {t("goToChat")}
            </Button>
          ) : null}
        </div>
      ) : problem ? (
        <p
          className="line-clamp-3 break-words text-muted-foreground text-xs"
          role="alert"
          title={problem}
        >
          <span className="font-medium text-foreground">{t("editFailed")}</span>{" "}
          {problem}
        </p>
      ) : null}
      <PromptInput
        className={cn(COMPOSER_INPUT_CLASS_NAME, "shadow-md")}
        onSubmit={async ({ files }) => {
          // The box keeps its files when they were not sent.
          if (!(await send(text, files))) throw new Error("not sent");
        }}
      >
        <PromptInputBody>
          <PromptAttachments />
          <ComposerActionMenu onInsert={insert} textareaRef={inputRef}>
            <RunSavedPromptSubmenu
              chatId={chatId}
              onRun={(saved) => void send(saved)}
              projectId={projectId}
            />
          </ComposerActionMenu>
          <PromptInputTextarea
            aria-label={t("editPlaceholder")}
            className="max-h-32 min-h-0 min-w-0 px-3 py-2"
            name="image-edit"
            onChange={(event) => setText(event.target.value)}
            placeholder={t("editPlaceholder")}
            ref={inputRef}
            rows={1}
            value={text}
          />
          <div className="flex shrink-0 items-center gap-1 pr-2">
            <PromptInputSubmit
              {...(stoppable
                ? { title: common("stop") }
                : { "aria-label": t("sendEdit"), title: t("sendEdit") })}
              className={COMPOSER_SUBMIT_CLASS_NAME}
              disabled={!stoppable && (!text.trim() || sending)}
              onStop={stop}
              status={stoppable ? "streaming" : "ready"}
            />
          </div>
        </PromptInputBody>
      </PromptInput>
    </div>
  );
};
