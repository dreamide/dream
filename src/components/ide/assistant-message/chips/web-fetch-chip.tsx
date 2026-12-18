import { GlobeIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { CodeBlock } from "@/components/ai-elements/code-block";
import { MessageResponse } from "@/components/ai-elements/message";
import type { ToolPart } from "@/components/ai-elements/tool";
import {
  describeWebFetch,
  getToolCallSource,
  type ToolLikePart,
} from "../../assistant-message-tools";
import {
  ActionApproval,
  ApprovalStatusLabel,
  CHIP_SUBTEXT_CLASSES,
  ChipButton,
  ChipContent,
  isRecord,
  isString,
  JsonBlock,
  type ToolApprovalHandler,
} from "../shared";
import { ToolOutputError, ToolOutputSection } from "../tool-output";

const getDisplayUrl = (url: string | null) => {
  if (!url) {
    return null;
  }

  try {
    const parsed = new URL(url);
    const path = `${parsed.pathname}${parsed.search}`;
    return `${parsed.hostname}${path === "/" ? "" : path}`;
  } catch {
    return url;
  }
};

const formatTextLength = (text: string | null) => {
  if (!text) {
    return null;
  }

  if (text.length < 1000) {
    return `${text.length} chars`;
  }

  return `${(text.length / 1000).toFixed(1)}k chars`;
};

export const WebFetchChip = ({
  defaultExpanded = false,
  onToolApproval,
  part,
}: {
  defaultExpanded?: boolean;
  onToolApproval?: ToolApprovalHandler;
  part: ToolLikePart;
}) => {
  const assistantT = useTranslations("assistant");
  const [expanded, setExpanded] = useState(defaultExpanded);
  const state = (part.state ?? "input-streaming") as ToolPart["state"];
  const isRunning = state === "input-available" || state === "input-streaming";
  const hasError = isString(part.errorText) && part.errorText.length > 0;
  const isApprovalRequested = state === "approval-requested";
  const {
    isWebSearch,
    prompt,
    query,
    text: outputText,
    url,
  } = describeWebFetch(getToolCallSource(part));
  const displayUrl = useMemo(() => getDisplayUrl(url), [url]);
  const label = displayUrl ?? (isWebSearch ? query : null);
  const fallbackLabel = isWebSearch
    ? assistantT("webSearch")
    : assistantT("webFetch");
  const outputLength = formatTextLength(outputText);
  const hasRawOutput = part.output != null;
  const approvalId = part.approval?.id;
  const canExpand = hasError || hasRawOutput || isRecord(part.input);

  useEffect(() => {
    if (defaultExpanded) {
      setExpanded(true);
    }
  }, [defaultExpanded]);

  return (
    <div className={expanded || isApprovalRequested ? "w-full" : undefined}>
      <div className="flex items-center gap-2">
        <ChipButton
          aria-label={label ? `${fallbackLabel} ${label}` : fallbackLabel}
          pending={isRunning || isApprovalRequested}
          hasError={hasError}
          canExpand={canExpand}
          expanded={expanded}
          onExpandedChange={setExpanded}
          tone="indigo"
        >
          <GlobeIcon className="size-3.5 shrink-0" />
          {label ? (
            <span
              className="max-w-64 truncate font-medium"
              title={url ?? query ?? ""}
            >
              {label}
            </span>
          ) : (
            <span className="font-medium">{fallbackLabel}</span>
          )}
          {outputLength ? (
            <span className={CHIP_SUBTEXT_CLASSES}>{outputLength}</span>
          ) : null}
        </ChipButton>
        <ApprovalStatusLabel approval={part.approval} state={state} />
      </div>
      {approvalId && part.approval && onToolApproval ? (
        <ActionApproval
          approval={part.approval}
          className="mt-2"
          onToolApproval={onToolApproval}
          state={state}
        >
          <span>
            {assistantT("allowFetching")}{" "}
            <code className="rounded bg-surface-50 dark:bg-surface-900 px-1 py-0.5 text-xs">
              {displayUrl ?? url ?? assistantT("requestedUrl")}
            </code>
            ?
          </span>
        </ActionApproval>
      ) : null}
      {expanded && canExpand ? (
        <ChipContent hasError={hasError} tone="indigo">
          {isRecord(part.input) ? (
            <ToolOutputSection title={assistantT("parameters")}>
              <div className="rounded-md bg-surface-50 dark:bg-surface-900">
                <CodeBlock
                  code={JSON.stringify(part.input, null, 2)}
                  language="json"
                />
              </div>
              {prompt ? (
                <p className="text-muted-foreground text-xs">{prompt}</p>
              ) : null}
            </ToolOutputSection>
          ) : null}
          {hasError ? (
            <ToolOutputError title={assistantT("error")}>
              {part.errorText}
            </ToolOutputError>
          ) : outputText ? (
            <ToolOutputSection title={assistantT("result")}>
              <div className="max-h-96 overflow-auto rounded-md border bg-background p-3 text-foreground">
                <MessageResponse>{outputText}</MessageResponse>
              </div>
            </ToolOutputSection>
          ) : hasRawOutput ? (
            <JsonBlock value={part.output} />
          ) : null}
        </ChipContent>
      ) : null}
    </div>
  );
};
