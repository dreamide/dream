import { useControllableState } from "@/hooks/use-controllable-state";
import { BrainIcon, ChevronDownIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ComponentProps, ReactNode } from "react";
import {
  createContext,
  lazy,
  memo,
  startTransition,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  getNextStreamingFrame,
  STREAMING_TEXT_REVEAL_DURATION_MS,
  STREAMING_TEXT_REVEAL_SETTLE_MS,
  StreamingMarkdownBlock,
  StreamingMarkdownBlockContext,
  type StreamingMarkdownBlockContextValue,
} from "@/components/ide/assistant-message/streaming-message";
import { normalizeCodeFenceLanguageMarkers } from "@/components/ai-elements/streamdown-code-block";
import { cn } from "@/lib/utils";

import { Shimmer } from "./shimmer";

interface ReasoningContextValue {
  contentId: string;
  isStreaming: boolean;
  isOpen: boolean;
  setIsOpen: (open: boolean) => void;
  duration: number | undefined;
  hasContent: boolean;
}

const ReasoningContext = createContext<ReasoningContextValue | null>(null);

export const useReasoning = () => {
  const context = useContext(ReasoningContext);
  if (!context) {
    throw new Error("Reasoning components must be used within Reasoning");
  }
  return context;
};

export type ReasoningProps = ComponentProps<"div"> & {
  isStreaming?: boolean;
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  duration?: number;
  hasContent?: boolean;
};

const AUTO_CLOSE_DELAY = 1000;
const MS_IN_S = 1000;

export const computeReasoningDurationSeconds = (
  startedAtMs: number,
  endedAtMs: number,
) => Math.max(1, Math.ceil(Math.max(0, endedAtMs - startedAtMs) / MS_IN_S));

export const getReasoningLabelKind = (
  isStreaming: boolean,
  duration?: number,
): "thinking" | "fewSeconds" | "seconds" => {
  if (isStreaming) {
    return "thinking";
  }
  if (duration === undefined || duration <= 0) {
    return "fewSeconds";
  }
  return "seconds";
};

const StreamdownReasoningRenderer = lazy(
  () => import("@/components/ai-elements/streamdown-reasoning-renderer"),
);

export const Reasoning = memo(
  ({
    className,
    isStreaming = false,
    open,
    defaultOpen,
    onOpenChange,
    duration: durationProp,
    hasContent = true,
    children,
    ...props
  }: ReasoningProps) => {
    const contentId = useId();
    const resolvedDefaultOpen = defaultOpen ?? isStreaming;
    // Track if defaultOpen was explicitly set to false (to prevent auto-open)
    const isExplicitlyClosed = defaultOpen === false;

    const [isOpen, setIsOpen] = useControllableState<boolean>({
      defaultProp: resolvedDefaultOpen,
      onChange: onOpenChange,
      prop: open,
    });
    const [duration, setDuration] = useControllableState<number | undefined>({
      defaultProp: undefined,
      prop: durationProp,
    });

    const hasEverStreamedRef = useRef(isStreaming);
    const [hasAutoClosed, setHasAutoClosed] = useState(false);
    const startTimeRef = useRef<number | null>(null);

    // Track when streaming starts and compute duration
    useEffect(() => {
      if (isStreaming) {
        hasEverStreamedRef.current = true;
        if (startTimeRef.current === null) {
          startTimeRef.current = Date.now();
        }
      } else if (startTimeRef.current !== null) {
        setDuration(
          computeReasoningDurationSeconds(startTimeRef.current, Date.now()),
        );
        startTimeRef.current = null;
      }
    }, [isStreaming, setDuration]);

    // Auto-open when streaming starts (unless explicitly closed)
    useEffect(() => {
      if (isStreaming && !isOpen && !isExplicitlyClosed) {
        setIsOpen(true);
      }
    }, [isStreaming, isOpen, setIsOpen, isExplicitlyClosed]);

    // Auto-close when streaming ends unless the caller explicitly wants it open.
    useEffect(() => {
      if (
        hasEverStreamedRef.current &&
        !isStreaming &&
        isOpen &&
        !hasAutoClosed &&
        defaultOpen !== true
      ) {
        const timer = setTimeout(() => {
          setIsOpen(false);
          setHasAutoClosed(true);
        }, AUTO_CLOSE_DELAY);

        return () => clearTimeout(timer);
      }
    }, [isStreaming, isOpen, setIsOpen, hasAutoClosed, defaultOpen]);

    const contextValue = useMemo(
      () => ({ contentId, duration, hasContent, isOpen, isStreaming, setIsOpen }),
      [contentId, duration, hasContent, isOpen, isStreaming, setIsOpen],
    );

    return (
      <ReasoningContext.Provider value={contextValue}>
        <div
          className={cn("not-prose mb-4", className)}
          data-open={isOpen ? "" : undefined}
          data-slot="collapsible"
          {...props}
        >
          {children}
        </div>
      </ReasoningContext.Provider>
    );
  },
);

export type ReasoningTriggerProps = ComponentProps<"button"> & {
  getThinkingMessage?: (isStreaming: boolean, duration?: number) => ReactNode;
};

export const ReasoningTrigger = memo(
  ({
    className,
    children,
    getThinkingMessage,
    onClick,
    ...props
  }: ReasoningTriggerProps) => {
    const aiT = useTranslations("aiElements");
    const { contentId, isStreaming, isOpen, setIsOpen, duration, hasContent } =
      useReasoning();
    const labelKind = getReasoningLabelKind(isStreaming, duration);
    const thinkingMessage = getThinkingMessage
      ? getThinkingMessage(isStreaming, duration)
      : labelKind === "thinking"
        ? <Shimmer duration={1}>{aiT("thinking")}</Shimmer>
        : labelKind === "fewSeconds"
          ? <span>{aiT("thoughtFewSeconds")}</span>
          : <span>{aiT("thoughtSeconds", { count: duration ?? 1 })}</span>;

    return (
      <button
        aria-controls={contentId}
        aria-expanded={isOpen}
        className={cn(
          "inline-flex w-fit items-center gap-1.5 rounded-full border border-stone-300 bg-stone-100 px-2.5 py-1 text-stone-700 text-xs transition-colors hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-950",
          className,
        )}
        data-open={isOpen ? "" : undefined}
        data-slot="collapsible-trigger"
        disabled={!hasContent}
        onClick={(event) => {
          onClick?.(event);
          if (!event.defaultPrevented && hasContent) {
            setIsOpen(!isOpen);
          }
        }}
        type="button"
        {...props}
      >
        {children ?? (
          <>
            <BrainIcon className="size-3.5 shrink-0" />
            {thinkingMessage}
            {hasContent && (
              <ChevronDownIcon
                className={cn(
                  "size-3.5 shrink-0 transition-transform",
                  isOpen ? "rotate-180" : "rotate-0",
                )}
              />
            )}
          </>
        )}
      </button>
    );
  },
);

export type ReasoningContentProps = ComponentProps<"div"> & {
  children: string;
};

export const ReasoningContent = memo(
  ({ className, children, ...props }: ReasoningContentProps) => {
    const { dir, ...contentProps } = props;
    const { contentId, isOpen, isStreaming } = useReasoning();
    const visibleChildrenRef = useRef(isStreaming ? "" : children);
    const animationStartOffsetRef = useRef(
      visibleChildrenRef.current.length,
    );
    const revealTimeoutIdRef = useRef<ReturnType<typeof setTimeout> | null>(
      null,
    );
    const animationTimeoutIdRef = useRef<ReturnType<typeof setTimeout> | null>(
      null,
    );
    const [visibleChildren, setVisibleChildren] = useState(
      visibleChildrenRef.current,
    );
    const [animateStreamedText, setAnimateStreamedText] = useState(false);

    const keepTextAnimationActive = useCallback(
      (settleAfterFinalTick: boolean) => {
        if (animationTimeoutIdRef.current !== null) {
          clearTimeout(animationTimeoutIdRef.current);
          animationTimeoutIdRef.current = null;
        }

        setAnimateStreamedText(true);

        if (settleAfterFinalTick) {
          animationTimeoutIdRef.current = setTimeout(() => {
            animationTimeoutIdRef.current = null;
            setAnimateStreamedText(false);
          }, STREAMING_TEXT_REVEAL_DURATION_MS + STREAMING_TEXT_REVEAL_SETTLE_MS);
        }
      },
      [],
    );

    // Flush synchronously when a later part arrives, even inside a collapsible
    // group or while a reveal transition is still pending.
    const renderedChildren = isStreaming ? visibleChildren : children;
    const isTextAnimating = isStreaming && animateStreamedText;
    const markdownText = useMemo(
      () => normalizeCodeFenceLanguageMarkers(renderedChildren),
      [renderedChildren],
    );
    const rawMarkdownAnimationStartOffset = isTextAnimating
      ? animationStartOffsetRef.current
      : renderedChildren.length;
    const markdownAnimationStartOffset = useMemo(
      () =>
        rawMarkdownAnimationStartOffset >= renderedChildren.length
          ? markdownText.length
          : normalizeCodeFenceLanguageMarkers(
              renderedChildren.slice(0, rawMarkdownAnimationStartOffset),
            ).length,
      [markdownText.length, rawMarkdownAnimationStartOffset, renderedChildren],
    );
    // Every markdown block consumes this context, so keep it stable while the
    // rendered text and animation are unchanged.
    const streamingMarkdownBlockContext =
      useMemo<StreamingMarkdownBlockContextValue>(
        () => ({
          animateStreamedText: isTextAnimating,
          markdownAnimationStartOffset,
          markdownText,
        }),
        [isTextAnimating, markdownAnimationStartOffset, markdownText],
      );

    useEffect(() => {
      if (revealTimeoutIdRef.current !== null) {
        clearTimeout(revealTimeoutIdRef.current);
        revealTimeoutIdRef.current = null;
      }

      // A reasoning part stops being the active streaming part as soon as a
      // later tool call or text part arrives. Flush any reveal backlog at that
      // point so newer content never renders ahead of older reasoning text.
      if (!isStreaming) {
        if (animationTimeoutIdRef.current !== null) {
          clearTimeout(animationTimeoutIdRef.current);
          animationTimeoutIdRef.current = null;
        }
        animationStartOffsetRef.current = children.length;
        visibleChildrenRef.current = children;
        setVisibleChildren(children);
        setAnimateStreamedText(false);
        return;
      }

      let cancelled = false;

      function scheduleRevealTick(delayMs: number) {
        revealTimeoutIdRef.current = setTimeout(() => {
          revealTimeoutIdRef.current = null;
          runRevealTick();
        }, delayMs);
      }

      function runRevealTick() {
        if (cancelled) {
          return;
        }

        const currentText = visibleChildrenRef.current;

        if (currentText === children) {
          return;
        }

        if (!children.startsWith(currentText)) {
          animationStartOffsetRef.current = children.length;
          visibleChildrenRef.current = children;
          keepTextAnimationActive(true);
          startTransition(() => {
            setVisibleChildren(children);
          });
          return;
        }

        const frame = getNextStreamingFrame(currentText, children, isStreaming);

        if (frame.nextText === currentText) {
          return;
        }

        animationStartOffsetRef.current = frame.animationStartOffset;
        visibleChildrenRef.current = frame.nextText;
        keepTextAnimationActive(frame.nextText === children);
        startTransition(() => {
          setVisibleChildren(frame.nextText);
        });

        if (frame.nextText !== children) {
          scheduleRevealTick(frame.intervalMs);
        }
      }

      scheduleRevealTick(0);

      return () => {
        cancelled = true;
        if (revealTimeoutIdRef.current !== null) {
          clearTimeout(revealTimeoutIdRef.current);
          revealTimeoutIdRef.current = null;
        }
      };
    }, [children, isStreaming, keepTextAnimationActive]);

    useEffect(
      () => () => {
        if (revealTimeoutIdRef.current !== null) {
          clearTimeout(revealTimeoutIdRef.current);
          revealTimeoutIdRef.current = null;
        }
        if (animationTimeoutIdRef.current !== null) {
          clearTimeout(animationTimeoutIdRef.current);
          animationTimeoutIdRef.current = null;
        }
      },
      [],
    );

    if (!isOpen) {
      return null;
    }

    return (
      <div
        className={cn(
          "dream-markdown-code-size mt-2 border-current border-l pl-3 text-stone-700 text-sm dark:text-stone-300",
          "outline-none",
          className,
        )}
        data-open=""
        data-slot="collapsible-content"
        dir={dir}
        id={contentId}
        {...contentProps}
      >
        <StreamingMarkdownBlockContext.Provider
          value={streamingMarkdownBlockContext}
        >
          <Suspense
            fallback={
              <pre className="whitespace-pre-wrap break-words font-sans">
                {markdownText}
              </pre>
            }
          >
            <StreamdownReasoningRenderer
              BlockComponent={StreamingMarkdownBlock}
              isAnimating={isTextAnimating}
            >
              {markdownText}
            </StreamdownReasoningRenderer>
          </Suspense>
        </StreamingMarkdownBlockContext.Provider>
      </div>
    );
  },
);

Reasoning.displayName = "Reasoning";
ReasoningTrigger.displayName = "ReasoningTrigger";
ReasoningContent.displayName = "ReasoningContent";
