import type { FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import { FileDiff, type FileDiffProps } from "@pierre/diffs/react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { formatDiffReferenceMessage } from "./diff-feedback";
import { FeedbackComposer } from "./feedback-composer";

export interface DiffFeedbackTarget {
  projectId: string;
  filePath: string;
  previousPath?: string | null;
}

const FEEDBACK_SELECTION_CSS = `
:host {
  --diffs-selection-base: var(--color-blue-500);
  --diffs-selection-number-fg: light-dark(var(--color-blue-800), var(--color-blue-200));
  --diffs-bg-selection-override: var(--color-blue-500);
  --diffs-bg-selection-number-override: var(--color-blue-500);
}
[data-utility-button] {
  background-color: var(--color-foreground);
  color: var(--color-background);
}
[data-line-annotation], [data-gutter-buffer='annotation'] {
  --diffs-line-bg: var(--color-background);
}
`;

export function InlineDiffFeedback({
  fileDiff,
  options,
  target,
}: {
  fileDiff: FileDiffMetadata;
  options: FileDiffProps<undefined, undefined>["options"];
  target: DiffFeedbackTarget;
}) {
  const chatT = useTranslations("chat");

  // Keep the live highlight separate from the committed comment range so the
  // form does not move or steal focus while the user is dragging.
  const [selection, setSelection] = useState<SelectedLineRange | null>(null);
  const [range, setRange] = useState<SelectedLineRange | null>(null);
  const [snapshot, setSnapshot] = useState(fileDiff);

  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const diffContainer = useRef<HTMLDivElement>(null);
  const commentInput = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!range) {
      setAnchor(null);
      return;
    }
    // Wait for the diff renderer to paint its controlled selection, then anchor
    // to the visually first selected gutter cell (also handles upward drags).
    const root =
      diffContainer.current?.querySelector(".dream-diff-viewer")?.shadowRoot;
    if (!root) return;
    let frame = 0;
    const updateAnchor = () => {
      const cells = Array.from(
        root?.querySelectorAll<HTMLElement>(
          "[data-column-number][data-selected-line]",
        ) ?? [],
      );
      cells.sort((a, b) => {
        const first = a.getBoundingClientRect();
        const second = b.getBoundingClientRect();
        return first.top - second.top || first.left - second.left;
      });
      setAnchor(cells[0] ?? null);
    };
    const scheduleUpdate = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(updateAnchor);
    };
    const observer = new MutationObserver(scheduleUpdate);
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-selected-line"],
    });
    scheduleUpdate();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [range]);

  const previewSelection = useCallback(
    (next: SelectedLineRange | null) => {
      if (range) return;
      setSelection(next);
    },
    [range],
  );
  const commitSelection = useCallback(
    (next: SelectedLineRange | null) => {
      if (range) return;
      setSelection(next);
      setRange(next);
      setSnapshot(fileDiff);
    },
    [range, fileDiff],
  );
  const cancel = () => {
    setRange(null);
    setAnchor(null);
    setSelection(null);
  };
  return (
    <div ref={diffContainer}>
      <FileDiff
        className="dream-diff-viewer w-full min-w-0"
        fileDiff={range ? snapshot : fileDiff}
        options={{
          ...options,
          unsafeCSS: `${options?.unsafeCSS ?? ""}\n${FEEDBACK_SELECTION_CSS}`,
          enableLineSelection: true,
          controlledSelection: true,
          onLineSelectionStart: previewSelection,
          onLineSelectionChange: previewSelection,
          onLineSelectionEnd: commitSelection,
          onGutterUtilityClick: commitSelection,
          enableGutterUtility: !range,
        }}
        selectedLines={selection}
      />
      <Popover
        open={!!range && !!anchor}
        onOpenChange={(open) => {
          if (!open) cancel();
        }}
      >
        <PopoverContent
          anchor={anchor}
          side="left"
          align="start"
          sideOffset={12}
          className="w-96 max-w-[calc(100vw-24px)] gap-0 overflow-hidden rounded-lg border border-surface-300 bg-surface-50 p-0 shadow-md ring-0 dark:border-surface-700 dark:bg-surface-900"
          initialFocus={commentInput}
          finalFocus={false}
          aria-label={chatT("selectedLines")}
        >
          {range && (
            <FeedbackComposer
              flush
              label={chatT("selectedLines")}
              sendLabel={chatT("sendMessage")}
              projectId={target.projectId}
              commentInput={commentInput}
              onClose={cancel}
              buildMessage={(comment) => ({
                references: [],
                text: formatDiffReferenceMessage(
                  target.filePath,
                  snapshot,
                  range,
                  comment,
                  target.previousPath,
                  options?.diffStyle,
                ),
              })}
            />
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
