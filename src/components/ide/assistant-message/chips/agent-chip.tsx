import { BotIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { CodeBlock } from "@/components/ai-elements/code-block";
import { MessageResponse } from "@/components/ai-elements/message";
import type { ToolPart } from "@/components/ai-elements/tool";
import {
  describeAgent,
  getToolCallSource,
  type ToolLikePart,
} from "../../assistant-message-tools";
import {
  CHIP_ERROR_SUBTEXT_CLASSES,
  CHIP_SUBTEXT_CLASSES,
  ChipButton,
  ChipContent,
  formatToolName,
  isRecord,
  isString,
  JsonBlock,
} from "../shared";
import { ToolOutputError, ToolOutputSection } from "../tool-output";

export const AgentChip = ({
  defaultExpanded = false,
  part,
}: {
  defaultExpanded?: boolean;
  part: ToolLikePart;
}) => {
  const assistantT = useTranslations("assistant");
  const [expanded, setExpanded] = useState(defaultExpanded);
  const state = (part.state ?? "input-streaming") as ToolPart["state"];
  const isRunning = state === "input-available" || state === "input-streaming";
  const hasError = isString(part.errorText) && part.errorText.length > 0;
  const {
    agentType: subagentType,
    description: givenDescription,
    outputText,
  } = describeAgent(getToolCallSource(part));
  const hasRawOutput = part.output != null;
  const hasInput = isRecord(part.input);
  const canExpand = hasError || hasRawOutput || hasInput;
  const description = givenDescription ?? assistantT("agent");
  const isGenericAgent = description === assistantT("agent");
  const displayDescription =
    isGenericAgent && isRunning ? assistantT("runningAgent") : description;
  useEffect(() => {
    if (defaultExpanded) {
      setExpanded(true);
    }
  }, [defaultExpanded]);

  return (
    <div className={expanded ? "w-full" : undefined}>
      <ChipButton
        pending={isRunning}
        hasError={hasError}
        canExpand={canExpand}
        expanded={expanded}
        onExpandedChange={setExpanded}
        aria-label={displayDescription}
        tone="slate"
      >
        <BotIcon className="size-3.5 shrink-0" />
        <span className="max-w-56 truncate font-medium">
          {displayDescription}
        </span>
        {subagentType ? (
          <span className={CHIP_SUBTEXT_CLASSES}>{subagentType}</span>
        ) : null}
        {!isGenericAgent || !isRunning ? (
          <span className={CHIP_SUBTEXT_CLASSES}>
            {isRunning ? assistantT("running") : formatToolName(state)}
          </span>
        ) : null}
        {hasError ? (
          <span className={CHIP_ERROR_SUBTEXT_CLASSES}>
            {assistantT("error")}
          </span>
        ) : null}
      </ChipButton>
      {expanded && canExpand ? (
        <ChipContent hasError={hasError} tone="slate">
          {hasInput ? (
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
            <ToolOutputError title={assistantT("result")}>
              {part.errorText}
            </ToolOutputError>
          ) : outputText ? (
            <ToolOutputSection title={assistantT("result")}>
              <div className="rounded-md border bg-background p-3 text-foreground">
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
