import type { FileUIPart, UIMessage } from "ai";
import { useTranslations } from "next-intl";
import { type RefObject, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { isRunInTranscript, visibleQueueRuns } from "@/lib/chat-queue";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { resolveChatModelSelection } from "../chat/chat-model-selection";
import {
  useChatModelOptions,
  useLiveTranscript,
} from "../chat/chat-panel-hooks";
import { getChatSession, stopChatTurn } from "../chat/chat-runtime";
import { sendChatMessage } from "../chat/chat-submission";
import type { ComposerDraft } from "../chat/composer-draft";
import { SessionComposer } from "../chat/session-composer";
import { useStableMessages } from "../chat/stable-messages";
import { isChatRunning, isChatWaitingOnUser } from "../chat-activity";
import { useChatTurnOutcomes } from "../chat-turn-outcome";
import { useHostAway } from "../connection/host-away-notice";
import { chatQueues, useIdeStore } from "../ide-store";
import { RunSavedPromptSubmenu } from "../saved-prompts/run-saved-prompt-submenu";
import { imageMention } from "./image-edit-message";
import {
  type ImageEditProgress,
  readImageEditProgress,
} from "./image-edit-progress";

export type ImageEditState = {
  messages: UIMessage[];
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
  const { messages: streamed, status } = useLiveTranscript({
    chatId,
    visible: active,
  });
  const messages = useStableMessages(streamed);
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
    messages,
    edit,
    queued: visibleQueueRuns(queue?.runs ?? []).some(
      (run) =>
        run.status === "queued" &&
        !isRunInTranscript(run, messages) &&
        files.some((file) => run.text.startsWith(imageMention(file))),
    ),
    running,
    waiting: running && waiting,
  };
};

/** Asks for a change to `file`, as a message to the chat beside it. */
export const ImageEditor = ({
  chat,
  file,
  inputRef,
  onOpenChat,
  project,
  state: { edit, queued, running, waiting, messages },
}: {
  chat: ChatConfig;
  file: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onOpenChat: () => void;
  project: ProjectConfig;
  state: ImageEditState;
}) => {
  const t = useTranslations("imagine");
  const chatId = chat.id;
  const away = useHostAway(project);
  // The open chat already refreshes the catalog. Don't poll it on every image.
  const options = useChatModelOptions(false, project);
  const modelSelection = useMemo(
    () => resolveChatModelSelection(chat, options),
    [chat, options],
  );
  const turnError = useChatTurnOutcomes((s) => s.errors[chatId] ?? null);
  const [draft, setDraft] = useState<ComposerDraft>({
    text: "",
    references: [],
  });
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  const send = async (files: FileUIPart[], saved?: string) => {
    const asked = saved === undefined ? draft : { text: saved, references: [] };
    if (!asked.text.trim() || sendingRef.current) return false;
    sendingRef.current = true;
    setSendError(null);
    setSending(true);
    if (saved === undefined)
      setDraft((current) =>
        current === asked ? { text: "", references: [] } : current,
      );
    const result = await sendChatMessage(
      chatId,
      { ...asked, files, editFile: file },
      { origin: "image-edit", draft: saved === undefined ? draft : undefined },
    );
    sendingRef.current = false;
    setSending(false);
    if (result.status === "sent") return true;
    setSendError(result.status === "failed" ? result.error : result.message);
    setDraft((current) => (current.text ? current : asked));
    return false;
  };

  const stop = () => {
    // The turn runs on the Host: stop it there, then stop following.
    stopChatTurn(chatId);
    void getChatSession(chatId).chat.stop();
  };

  const failed = edit && !running && edit.made.length === 0;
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
    <div className="mx-auto flex w-full max-w-[716px] shrink-0 flex-col gap-2 pt-2">
      {progress ? (
        <div className="flex items-center gap-2 px-2 text-muted-foreground text-xs">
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
          className="line-clamp-3 break-words px-2 text-muted-foreground text-xs"
          role="alert"
          title={problem}
        >
          <span className="font-medium text-foreground">{t("editFailed")}</span>{" "}
          {problem}
        </p>
      ) : null}
      <SessionComposer
        chat={chat}
        messages={messages}
        draft={draft}
        onDraftChange={setDraft}
        editInput={{
          ref: inputRef,
          placeholder: t("editPlaceholder"),
          submitLabel: t("sendEdit"),
          sending,
        }}
        isActive={!away}
        isProcessing={running}
        isWorking={running || sending}
        modelSelection={modelSelection}
        projectPath={project.path}
        promptDomId={`image-edit-${chatId}`}
        promptInputDomId={`image-edit-input-${chatId}`}
        status={running ? "streaming" : "ready"}
        onStop={stop}
        onSubmit={async ({ files }) => {
          if (!(await send(files))) throw new Error("not sent");
        }}
        actionMenuItems={
          <RunSavedPromptSubmenu
            chatId={chatId}
            projectId={project.id}
            onRun={(text) => void send([], text)}
          />
        }
      />
    </div>
  );
};
