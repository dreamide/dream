import { WrenchIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import type { BundledLanguage } from "shiki";
import type { ToolPart } from "@/components/ai-elements/tool";
import { cn } from "@/lib/utils";
import {
  describeTaskOutput,
  getToolCallSource,
  type ToolLikePart,
} from "../../assistant-message-tools";
import { stringifyPart } from "../../ide-state";
import {
  CHIP_ERROR_SUBTEXT_CLASSES,
  CHIP_SUBTEXT_CLASSES,
  ChipButton,
  ChipContent,
  isRecord,
  isString,
} from "../shared";
import { ToolCodePanel } from "../tool-output";

export const TaskOutputChip = ({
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
  const { outputText, taskId } = describeTaskOutput(getToolCallSource(part));
  const parametersCode = isRecord(part.input)
    ? JSON.stringify(part.input, null, 2)
    : null;
  const hasRawOutput = part.output != null;
  const resultCode = hasError
    ? (part.errorText ?? "")
    : outputText !== null
      ? outputText
      : hasRawOutput
        ? stringifyPart(part.output)
        : null;
  const canExpand = parametersCode !== null || resultCode !== null;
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
    <div className={expanded ? "w-full" : undefined}>
      <ChipButton
        pending={isRunning}
        hasError={hasError}
        canExpand={canExpand}
        expanded={expanded}
        onExpandedChange={setExpanded}
        aria-label={assistantT("taskOutput")}
        tone="cyan"
      >
        <WrenchIcon className="size-3.5 shrink-0" />
        {!isRunning ? (
          <>
            <span className="font-medium">{assistantT("taskOutput")}</span>
            {taskId ? (
              <span className={cn("max-w-28 truncate", CHIP_SUBTEXT_CLASSES)}>
                {taskId}
              </span>
            ) : null}
            <span className={CHIP_SUBTEXT_CLASSES}>
              {assistantT(`toolState.${state}`)}
            </span>
            {hasError ? (
              <span className={CHIP_ERROR_SUBTEXT_CLASSES}>
                {assistantT("error")}
              </span>
            ) : null}
          </>
        ) : null}
      </ChipButton>
      {expanded && canExpand ? (
        <ChipContent hasError={hasError} tone="cyan">
          <ToolCodePanel
            input={
              parametersCode !== null
                ? {
                    code: parametersCode,
                    label: assistantT("parameters"),
                    language: "json",
                  }
                : null
            }
            output={
              resultCode !== null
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
