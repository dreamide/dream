import {
  ChevronDown,
  ChevronRight,
  Clock,
  Pause,
  Play,
  RotateCcw,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { visibleQueueRuns } from "@/lib/chat-queue";
import { getModelDisplayLabel } from "@/lib/models";
import type { AiProvider } from "@/types/ide";
import { chatQueues } from "../ide-store";
import { ALL_PROVIDERS } from "../ide-types";
import { ProviderIcon } from "../provider-presentation";
import type { ChatModelSelection } from "./chat-model-selection";

const isAiProvider = (value: string): value is AiProvider =>
  (ALL_PROVIDERS as readonly string[]).includes(value);

const resolveRunModelLabel = (
  provider: string,
  model: string,
  modelSelection?: ChatModelSelection,
) => {
  const match = modelSelection?.allModelOptions.find(
    (option) => option.provider === provider && option.id === model,
  );
  if (match) return match.label;
  return getModelDisplayLabel(
    isAiProvider(provider) ? provider : undefined,
    model,
    undefined,
  );
};

export function ChatQueue({
  chatId,
  modelSelection,
}: {
  chatId: string;
  modelSelection?: ChatModelSelection;
}) {
  const t = useTranslations("chat");
  const view = useStore(chatQueues.views, (state) => state.get(chatId));
  const { queue, error } = view ?? {};
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    void chatQueues.refresh(chatId);
  }, [chatId]);

  const runs = visibleQueueRuns(queue?.runs ?? []);
  if (!runs.length && !error) return null;

  const hasQueued = runs.some((run) => run.status === "queued");
  const hasFailed = runs.some((run) => run.status === "failed");
  const hasInterrupted = runs.some((run) => run.status === "interrupted");
  const canTogglePause = Boolean(queue?.paused || hasQueued);

  return (
    <div aria-live="polite" className="text-xs" data-chat-queue="">
      <div className="flex items-center justify-between gap-2 px-2 py-1">
        <button
          aria-expanded={!collapsed}
          className="flex min-w-0 items-center gap-1.5 rounded px-1 py-0.5 font-medium text-muted-foreground text-xs transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={() => setCollapsed((current) => !current)}
          type="button"
        >
          {collapsed ? (
            <ChevronRight className="size-3.5 shrink-0" />
          ) : (
            <ChevronDown className="size-3.5 shrink-0" />
          )}
          <span className="truncate">
            {t(queue?.paused ? "queuePaused" : "queueTitle")}
          </span>
          {runs.length > 0 ? (
            <span className="tabular-nums text-muted-foreground/80">
              ({runs.length})
            </span>
          ) : null}
          {queue?.paused ? (
            <StatusDot color="amber" pulse={false} title={t("queuePaused")} />
          ) : collapsed && hasFailed ? (
            <StatusDot
              color="red"
              pulse={false}
              title={t("queueStatus.failed")}
            />
          ) : collapsed && hasInterrupted ? (
            <StatusDot
              color="amber"
              pulse={false}
              title={t("queueStatus.interrupted")}
            />
          ) : null}
        </button>

        {canTogglePause ? (
          <Button
            aria-label={t(queue?.paused ? "queueResume" : "queuePause")}
            className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
            onClick={() =>
              void chatQueues.control({
                action: queue?.paused ? "resume" : "pause",
                chatId,
              })
            }
            size="icon-sm"
            title={t(queue?.paused ? "queueResume" : "queuePause")}
            type="button"
            variant="ghost"
          >
            {queue?.paused ? (
              <Play className="size-3" />
            ) : (
              <Pause className="size-3" />
            )}
          </Button>
        ) : null}
      </div>

      {error ? (
        <p className="px-3 pb-1.5 text-destructive text-xs" role="alert">
          {error}
        </p>
      ) : null}

      {!collapsed && runs.length > 0 ? (
        <ol className="max-h-28 space-y-0.5 overflow-y-auto px-1.5 pb-1.5">
          {runs.map((run) => {
            const label = run.text || t("queueAttachment");
            const modelLabel = resolveRunModelLabel(
              run.provider,
              run.model,
              modelSelection,
            );
            const showModel =
              !modelSelection ||
              run.model !== modelSelection.selectedModel ||
              run.provider !== modelSelection.selectedProvider;
            const retryable =
              run.status === "failed" || run.status === "interrupted";
            const statusText = t(`queueStatus.${run.status}`);

            return (
              <li
                className="rounded-md px-1.5 py-1 transition-colors hover:bg-surface-200/50 dark:hover:bg-surface-800/50"
                key={run.id}
              >
                <div className="flex items-center gap-2">
                  <span
                    className="flex size-3.5 shrink-0 items-center justify-center"
                    title={statusText}
                  >
                    {run.status === "failed" ? (
                      <StatusDot
                        aria-label={statusText}
                        color="red"
                        pulse={false}
                      />
                    ) : run.status === "interrupted" ? (
                      <StatusDot
                        aria-label={statusText}
                        color="amber"
                        pulse={false}
                      />
                    ) : (
                      <Clock
                        aria-label={statusText}
                        className="size-3 text-muted-foreground"
                      />
                    )}
                  </span>

                  <span
                    className="min-w-0 flex-1 truncate text-foreground text-xs"
                    title={run.text || undefined}
                  >
                    {label}
                  </span>

                  {showModel ? (
                    <span
                      className="hidden shrink-0 items-center gap-1 text-[11px] text-muted-foreground @sm/chat-composer:inline-flex"
                      title={modelLabel}
                    >
                      {isAiProvider(run.provider) ? (
                        <ProviderIcon
                          className="size-3 shrink-0"
                          provider={run.provider}
                        />
                      ) : null}
                      <span className="max-w-32 truncate">{modelLabel}</span>
                    </span>
                  ) : null}

                  <div className="flex shrink-0 items-center gap-0.5">
                    {retryable ? (
                      <Button
                        aria-label={t("queueRetry")}
                        className="size-6 text-muted-foreground hover:text-foreground"
                        onClick={() =>
                          void chatQueues.control({
                            action: "retry",
                            chatId,
                            id: run.id,
                          })
                        }
                        size="icon-sm"
                        title={t("queueRetry")}
                        type="button"
                        variant="ghost"
                      >
                        <RotateCcw className="size-3" />
                      </Button>
                    ) : null}
                    <Button
                      aria-label={t(retryable ? "queueRemove" : "queueCancel")}
                      className="size-6 text-muted-foreground hover:text-destructive"
                      onClick={() =>
                        void chatQueues.control({
                          action: "cancel",
                          chatId,
                          id: run.id,
                        })
                      }
                      size="icon-sm"
                      title={t(retryable ? "queueRemove" : "queueCancel")}
                      type="button"
                      variant="ghost"
                    >
                      <X className="size-3" />
                    </Button>
                  </div>
                </div>

                {run.error ? (
                  <p className="mt-0.5 pl-5.5 text-destructive text-xs">
                    {run.error}
                  </p>
                ) : run.status === "interrupted" ? (
                  <p className="mt-0.5 pl-5.5 text-muted-foreground text-xs">
                    {t("queueInterruptedHint")}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}
