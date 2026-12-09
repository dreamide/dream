import { PackageIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import type { BundledLanguage } from "shiki";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ai-elements/code-block";
import type { ToolPart } from "@/components/ai-elements/tool";
import { cn } from "@/lib/utils";
import {
  describeSkill,
  getToolCallSource,
  type ToolLikePart,
} from "../../assistant-message-tools";
import { stringifyPart } from "../../ide-state";
import {
  ActionApproval,
  ApprovalStatusLabel,
  CHIP_ERROR_SUBTEXT_CLASSES,
  CHIP_SUBTEXT_CLASSES,
  ChipButton,
  ChipContent,
  isString,
  RUN_COMMAND_HEADER_CLASSES,
  type ToolApprovalHandler,
} from "../shared";

export const SkillChip = ({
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
  const approvalId = part.approval?.id;
  const { args, name, outputText } = describeSkill(getToolCallSource(part));
  const skillLabel = assistantT("skill");
  const label = name ?? skillLabel;
  const ariaLabel = name ? `${skillLabel} ${name}` : skillLabel;
  const hasRawOutput = part.output != null;
  const resultCode = hasError
    ? (part.errorText ?? "")
    : outputText !== null
      ? outputText
      : hasRawOutput
        ? stringifyPart(part.output)
        : null;
  const hasResult = resultCode !== null && resultCode.length > 0;
  const canExpand = args !== null || hasResult;
  const resultLanguage: BundledLanguage = hasError
    ? "log"
    : outputText?.trimStart().startsWith("<")
      ? "xml"
      : outputText !== null
        ? "log"
        : "json";

  useEffect(() => {
    if (defaultExpanded) {
      setExpanded(true);
    }
  }, [defaultExpanded]);

  return (
    <div className={expanded || isApprovalRequested ? "w-full" : undefined}>
      <div className="flex items-center gap-2">
        <ChipButton
          aria-label={ariaLabel}
          className={cn(
            canExpand && "cursor-pointer",
            (isRunning || isApprovalRequested) && "animate-pulse",
          )}
          hasError={hasError}
          onClick={() => canExpand && setExpanded(!expanded)}
          tone="sky"
          type="button"
        >
          <PackageIcon className="size-3.5 shrink-0" />
          <span
            className="max-w-56 truncate font-medium"
            title={name ?? undefined}
          >
            {label}
          </span>
          {isRunning ? (
            <span className={CHIP_SUBTEXT_CLASSES}>
              {assistantT("running")}
            </span>
          ) : null}
          {hasError ? (
            <span className={CHIP_ERROR_SUBTEXT_CLASSES}>
              {assistantT("error")}
            </span>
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
          <span>{assistantT("allowTool", { tool: ariaLabel })}</span>
        </ActionApproval>
      ) : null}
      {expanded && canExpand ? (
        <ChipContent hasError={hasError} tone="sky">
          <div className="overflow-hidden rounded-md border bg-background">
            {args !== null ? (
              <CodeBlock
                className="max-h-64 flex flex-col rounded-none border-0 [&>div:last-child]:min-h-0 [&>div:last-child]:flex-1 [&_pre]:text-xs"
                code={args}
                language="log"
                style={{ contentVisibility: "visible" }}
              >
                <CodeBlockHeader className={RUN_COMMAND_HEADER_CLASSES}>
                  <CodeBlockTitle>
                    <CodeBlockFilename>
                      {assistantT("parameters")}
                    </CodeBlockFilename>
                  </CodeBlockTitle>
                  <CodeBlockActions>
                    <CodeBlockCopyButton className="h-7 w-7 [&_svg]:size-3" />
                  </CodeBlockActions>
                </CodeBlockHeader>
              </CodeBlock>
            ) : null}
            {args !== null && hasResult ? <div className="border-t" /> : null}
            {hasResult ? (
              <CodeBlock
                className="max-h-96 flex flex-col rounded-none border-0 [&>div:last-child]:min-h-0 [&>div:last-child]:flex-1 [&_pre]:text-xs"
                code={resultCode}
                language={resultLanguage}
                style={{ contentVisibility: "visible" }}
              >
                <CodeBlockHeader className={RUN_COMMAND_HEADER_CLASSES}>
                  <CodeBlockTitle>
                    <CodeBlockFilename>
                      {hasError ? assistantT("error") : assistantT("result")}
                    </CodeBlockFilename>
                  </CodeBlockTitle>
                  <CodeBlockActions>
                    <CodeBlockCopyButton className="h-7 w-7 [&_svg]:size-3" />
                  </CodeBlockActions>
                </CodeBlockHeader>
              </CodeBlock>
            ) : null}
          </div>
        </ChipContent>
      ) : null}
    </div>
  );
};
