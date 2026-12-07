import { ActivityIcon, CircleStopIcon, ListChecksIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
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
  describeManageTask,
  getToolCallSource,
  type ToolLikePart,
} from "../../assistant-message-tools";
import { stringifyPart } from "../../ide-state";
import {
  CHIP_ERROR_SUBTEXT_CLASSES,
  CHIP_SUBTEXT_CLASSES,
  ChipButton,
  ChipContent,
  isString,
  RUN_COMMAND_HEADER_CLASSES,
} from "../shared";

const ACTIONS = {
  kill: { Icon: CircleStopIcon, labelKey: "stopTask" },
  status: { Icon: ActivityIcon, labelKey: "taskStatus" },
} as const;

/** "RUNNING" or "not_found" as "Running" or "Not found". */
const formatTaskStatus = (status: string) => {
  const words = status.replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** Antigravity's manage_task: a check on, or a stop of, a background command. */
export const ManageTaskChip = ({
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
  const { action, outputText, status, taskId } = describeManageTask(
    getToolCallSource(part),
  );
  const { Icon, labelKey } =
    action === "kill" || action === "status"
      ? ACTIONS[action]
      : { Icon: ListChecksIcon, labelKey: "manageTask" as const };
  const label = assistantT(labelKey);
  const resultCode = hasError
    ? (part.errorText ?? "")
    : (outputText ?? (part.output != null ? stringifyPart(part.output) : null));
  const canExpand = resultCode !== null && resultCode.length > 0;

  useEffect(() => {
    if (defaultExpanded) {
      setExpanded(true);
    }
  }, [defaultExpanded]);

  return (
    <div className={expanded ? "w-full" : undefined}>
      <ChipButton
        className={cn(
          canExpand && "cursor-pointer",
          isRunning && "animate-pulse",
        )}
        hasError={hasError}
        onClick={() => canExpand && setExpanded(!expanded)}
        aria-label={taskId ? `${label} ${taskId}` : label}
        tone="amber"
        type="button"
      >
        <Icon className="size-3.5 shrink-0" />
        <span className="font-medium">{label}</span>
        {taskId ? (
          <span className={cn("max-w-28 truncate", CHIP_SUBTEXT_CLASSES)}>
            {taskId}
          </span>
        ) : null}
        {!isRunning ? (
          <span className={CHIP_SUBTEXT_CLASSES}>
            {status
              ? formatTaskStatus(status)
              : assistantT(`toolState.${state}`)}
          </span>
        ) : null}
        {hasError ? (
          <span className={CHIP_ERROR_SUBTEXT_CLASSES}>
            {assistantT("error")}
          </span>
        ) : null}
      </ChipButton>
      {expanded && canExpand ? (
        <ChipContent hasError={hasError} tone="amber">
          <div className="overflow-hidden rounded-md border bg-background">
            <CodeBlock
              className="max-h-96 flex flex-col rounded-none border-0 [&>div:last-child]:min-h-0 [&>div:last-child]:flex-1 [&_pre]:text-xs"
              code={resultCode}
              language="log"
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
          </div>
        </ChipContent>
      ) : null}
    </div>
  );
};
