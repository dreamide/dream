import type { UIMessage } from "ai";
import { Pause, Play, RotateCcw, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo } from "react";
import { useStore } from "zustand";
import { Message, MessageContent } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import {
  isRunInTranscript,
  type OpenChatRun,
  visibleQueueRuns,
} from "@/lib/chat-queue";
import { getModelDisplayLabel } from "@/lib/models";
import type { AiProvider } from "@/types/ide";
import { chatQueues, useIdeStore } from "../ide-store";
import { ALL_PROVIDERS } from "../ide-types";
import { ProviderIcon } from "../provider-presentation";
import type { ChatModelSelection } from "./chat-model-selection";
import { CollapsibleUserMessage } from "./collapsible-user-message";
import { UserMessageContent } from "./message-content";

const isAiProvider = (value: string): value is AiProvider =>
  (ALL_PROVIDERS as readonly string[]).includes(value);

const resolveRunModelLabel = (
  provider: string,
  model: string,
  modelSelection: ChatModelSelection,
) => {
  const match = modelSelection.allModelOptions.find(
    (option) => option.provider === provider && option.id === model,
  );
  if (match) return match.label;
  return getModelDisplayLabel(
    isAiProvider(provider) ? provider : undefined,
    model,
    undefined,
  );
};

/** A queued message as the transcript will show it, outlined until it runs. */
function QueuedMessage({
  projectPath,
  text,
}: {
  projectPath: string;
  text: string;
}) {
  const message = useMemo<UIMessage>(
    () => ({ id: "queued", role: "user", parts: [{ type: "text", text }] }),
    [text],
  );
  return (
    <MessageContent className="group-[.is-user]:border group-[.is-user]:border-surface-300 group-[.is-user]:border-dashed group-[.is-user]:bg-transparent group-[.is-user]:text-muted-foreground dark:group-[.is-user]:border-surface-700">
      <CollapsibleUserMessage fadeClassName="from-surface-50 dark:from-surface-900">
        <UserMessageContent message={message} projectPath={projectPath} />
      </CollapsibleUserMessage>
    </MessageContent>
  );
}

/**
 * The messages waiting behind the current turn, after the transcript they
 * will join. A run whose message is already there shows only its status and
 * actions.
 */
export function ChatQueue({
  chatId,
  messages,
  modelSelection,
  projectPath,
}: {
  chatId: string;
  messages: readonly UIMessage[];
  modelSelection: ChatModelSelection;
  projectPath: string;
}) {
  const t = useTranslations("chat");
  const view = useStore(chatQueues.views, (state) => state.get(chatId));
  const isSending = useIdeStore((s) => Boolean(s.sendingChatIds[chatId]));
  const { queue, error } = view ?? {};

  useEffect(() => {
    void chatQueues.refresh(chatId);
  }, [chatId]);

  const items = visibleQueueRuns(queue?.runs ?? [])
    .map((run) => ({ run, inTranscript: isRunInTranscript(run, messages) }))
    // A message sent to an idle chat is queued for the moment before it runs.
    .filter(
      ({ run, inTranscript }) =>
        !(isSending && inTranscript && run.status === "queued"),
    );
  if (!items.length && !error) return null;

  const paused = Boolean(queue?.paused);
  const canTogglePause =
    paused || items.some(({ run }) => run.status === "queued");
  const control = (
    action: "cancel" | "pause" | "resume" | "retry",
    id?: string,
  ) => void chatQueues.control({ action, chatId, ...(id ? { id } : {}) });

  const renderActions = (run: OpenChatRun, isFirst: boolean) => {
    const retryable = run.status === "failed" || run.status === "interrupted";
    const showPaused = isFirst && paused && run.status === "queued";
    const modelLabel = resolveRunModelLabel(
      run.provider,
      run.model,
      modelSelection,
    );
    const showModel =
      run.model !== modelSelection.selectedModel ||
      run.provider !== modelSelection.selectedProvider;
    const removeLabel = t(retryable ? "queueRemove" : "queueCancel");

    return (
      <div className="flex min-h-6 flex-wrap items-center justify-end gap-x-2 gap-y-1 text-muted-foreground text-xs">
        {showModel ? (
          <span className="inline-flex min-w-0 items-center gap-1">
            {isAiProvider(run.provider) ? (
              <ProviderIcon
                className="size-3 shrink-0"
                provider={run.provider}
              />
            ) : null}
            <span className="max-w-40 truncate" title={modelLabel}>
              {modelLabel}
            </span>
          </span>
        ) : null}
        <span className="inline-flex items-center gap-1.5">
          {retryable || showPaused ? (
            <StatusDot
              color={run.status === "failed" ? "red" : "amber"}
              pulse={false}
            />
          ) : null}
          {t(showPaused ? "queuePaused" : `queueStatus.${run.status}`)}
        </span>
        <div className="flex items-center gap-0.5">
          {/* The queue's own control sits with the message next in line. */}
          {isFirst && canTogglePause ? (
            paused ? (
              <Button
                onClick={() => control("resume")}
                size="xs"
                type="button"
                variant="ghost"
              >
                <Play />
                {t("queueResume")}
              </Button>
            ) : (
              <Button
                aria-label={t("queuePause")}
                onClick={() => control("pause")}
                size="icon-xs"
                title={t("queuePause")}
                type="button"
                variant="ghost"
              >
                <Pause />
              </Button>
            )
          ) : null}
          {retryable ? (
            <Button
              onClick={() => control("retry", run.id)}
              size="xs"
              type="button"
              variant="ghost"
            >
              <RotateCcw />
              {t("queueRetry")}
            </Button>
          ) : null}
          <Button
            aria-label={removeLabel}
            className="hover:text-destructive"
            onClick={() => control("cancel", run.id)}
            size="icon-xs"
            title={removeLabel}
            type="button"
            variant="ghost"
          >
            <X />
          </Button>
        </div>
      </div>
    );
  };

  return (
    <div className="w-full pb-4">
      {items.length > 0 ? (
        <ol aria-label={t("queueTitle")} className="space-y-3">
          {items.map(({ run, inTranscript }, index) => (
            <li key={run.id}>
              <Message className="gap-1" from="user">
                {inTranscript ? null : (
                  <QueuedMessage
                    projectPath={projectPath}
                    text={run.text || t("queueAttachment")}
                  />
                )}
                {run.error ? (
                  <p className="break-words text-right text-destructive text-xs">
                    {run.error}
                  </p>
                ) : run.status === "interrupted" ? (
                  <p className="text-right text-muted-foreground text-xs">
                    {t("queueInterruptedHint")}
                  </p>
                ) : null}
                {renderActions(run, index === 0)}
              </Message>
            </li>
          ))}
        </ol>
      ) : null}
      {error ? (
        <p className="mt-1 text-right text-destructive text-xs" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
