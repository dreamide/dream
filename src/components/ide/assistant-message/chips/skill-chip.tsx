import { PackageIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import type { BundledLanguage } from "shiki";
import type { ToolPart } from "@/components/ai-elements/tool";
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
  type ToolApprovalHandler,
} from "../shared";
import { ToolCodePanel } from "../tool-output";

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
          pending={isRunning || isApprovalRequested}
          hasError={hasError}
          canExpand={canExpand}
          expanded={expanded}
          onExpandedChange={setExpanded}
          tone="sky"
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
          <ToolCodePanel
            input={
              args !== null
                ? {
                    code: args,
                    label: assistantT("parameters"),
                    language: "log",
                  }
                : null
            }
            output={
              hasResult
                ? {
                    code: resultCode,
                    label: hasError
                      ? assistantT("error")
                      : assistantT("result"),
                    language: resultLanguage,
                  }
                : null
            }
          />
        </ChipContent>
      ) : null}
    </div>
  );
};
