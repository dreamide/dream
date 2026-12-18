import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import {
  createBrowserFeedbackAttachment,
  formatElementFeedbackMessage,
  formatElementSource,
} from "./browser-feedback";
import type { InspectedElement } from "./browser-inspector-script";
import { FeedbackComposer } from "./feedback-composer";

export interface BrowserElementSelection {
  element: InspectedElement;
  /** PNG data URL of the element, when the capture succeeded. */
  imageDataUrl: string | null;
  tabId: string;
}

export interface BrowserElementFeedbackProps {
  onClose: () => void;
  projectId: string;
  selection: BrowserElementSelection;
}

/** Comment form for a picked element, docked over the bottom of the preview. */
export function BrowserElementFeedback({
  onClose,
  projectId,
  selection,
}: BrowserElementFeedbackProps) {
  const browserT = useTranslations("browser");

  const commentInput = useRef<HTMLTextAreaElement>(null);
  const { element } = selection;
  const component = element.component;
  const source = formatElementSource(component?.source ?? null);

  useEffect(() => {
    commentInput.current?.focus();
  }, []);

  return (
    <FeedbackComposer
      projectId={projectId}
      commentInput={commentInput}
      className="absolute right-3 bottom-3 left-3 z-20 rounded-lg border border-surface-300 bg-surface-50 p-2 shadow-md dark:border-surface-700 dark:bg-surface-900"
      label={browserT("sendToChat")}
      sendLabel={browserT("sendToChat")}
      onClose={onClose}
      buildMessage={(comment) => ({
        text: formatElementFeedbackMessage({ comment, element }),
        references: [],
        files: selection.imageDataUrl
          ? [createBrowserFeedbackAttachment(selection.imageDataUrl)]
          : [],
      })}
    >
      <div className="flex items-start gap-2 px-1 pb-2">
        {selection.imageDataUrl ? (
          <img
            alt=""
            className="max-h-16 max-w-28 shrink-0 rounded border border-surface-200 object-contain dark:border-surface-800"
            draggable={false}
            src={selection.imageDataUrl}
          />
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <code className="truncate rounded bg-blue-500/15 px-1.5 py-0.5 font-mono text-blue-700 text-xs dark:text-blue-300">
              {element.name}
            </code>
            <span className="shrink-0 text-muted-foreground text-xs">
              {Math.round(element.rect.width)}×{Math.round(element.rect.height)}
            </span>
          </div>
          {component?.components.length ? (
            <div
              className="mt-1 truncate text-muted-foreground text-xs"
              title={component.components.join(" < ")}
            >
              {component.components.join(" ‹ ")}
            </div>
          ) : null}
          {source ? (
            <div
              className="truncate font-mono text-[11px] text-muted-foreground"
              title={source}
            >
              {source}
            </div>
          ) : null}
        </div>
        <button
          aria-label={browserT("feedbackCancel")}
          className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          onClick={onClose}
          title={browserT("feedbackCancel")}
          type="button"
        >
          <X className="size-4" />
        </button>
      </div>
    </FeedbackComposer>
  );
}
