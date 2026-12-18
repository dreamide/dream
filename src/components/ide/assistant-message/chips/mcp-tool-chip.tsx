import { NetworkIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { CodeBlock } from "@/components/ai-elements/code-block";
import type { ToolPart } from "@/components/ai-elements/tool";
import {
  describeMcp,
  getToolName,
  type ToolLikePart,
} from "../../assistant-message-tools";
import {
  ActionApproval,
  ApprovalStatusLabel,
  CHIP_SUBTEXT_CLASSES,
  ChipButton,
  ChipContent,
  formatToolName,
  isRecord,
  isString,
  JsonBlock,
  type ToolApprovalHandler,
} from "../shared";
import { ToolOutputError, ToolOutputSection } from "../tool-output";

export const McpToolChip = ({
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
  const toolName = getToolName(part);
  const { command, server } = describeMcp({ toolName });
  const mcpInfo = server && command ? { command, server } : null;
  const label = mcpInfo
    ? `${mcpInfo.server} - ${mcpInfo.command}`
    : formatToolName(toolName);
  const state = (part.state ?? "input-streaming") as ToolPart["state"];
  const isRunning = state === "input-available" || state === "input-streaming";
  const hasError = isString(part.errorText) && part.errorText.length > 0;
  const isApprovalRequested = state === "approval-requested";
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
          aria-label={label}
          pending={isRunning || isApprovalRequested}
          hasError={hasError}
          canExpand={canExpand}
          expanded={expanded}
          onExpandedChange={setExpanded}
          tone="teal"
        >
          <NetworkIcon className="size-3.5 shrink-0" />
          {mcpInfo ? (
            <>
              <span className="max-w-40 truncate font-medium" title={toolName}>
                {mcpInfo.server}
              </span>
              <span className={CHIP_SUBTEXT_CLASSES}>{mcpInfo.command}</span>
            </>
          ) : (
            <span className="max-w-64 truncate font-medium" title={toolName}>
              {label}
            </span>
          )}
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
          <span>{assistantT("allowTool", { tool: label })}</span>
        </ActionApproval>
      ) : null}
      {expanded && canExpand ? (
        <ChipContent hasError={hasError} tone="teal">
          {isRecord(part.input) ? (
            <ToolOutputSection title={assistantT("parameters")}>
              <div className="rounded-md bg-surface-50 dark:bg-surface-900">
                <CodeBlock
                  code={JSON.stringify(part.input, null, 2)}
                  language="json"
                />
              </div>
            </ToolOutputSection>
          ) : null}
          {hasError ? (
            <ToolOutputError title={assistantT("error")}>
              {part.errorText}
            </ToolOutputError>
          ) : hasRawOutput ? (
            <ToolOutputSection title={assistantT("result")}>
              {isString(part.output) ? (
                <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-md border bg-background p-3 text-foreground text-xs">
                  {part.output}
                </pre>
              ) : (
                <JsonBlock value={part.output} />
              )}
            </ToolOutputSection>
          ) : null}
        </ChipContent>
      ) : null}
    </div>
  );
};
