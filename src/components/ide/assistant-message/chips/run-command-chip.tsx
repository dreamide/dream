import { TerminalIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import {
  describeCommand,
  getToolCallSource,
} from "../../assistant-message-tools";
import {
  ActionApproval,
  type ApprovalChipProps,
  ApprovalStatusLabel,
  CHIP_ERROR_SUBTEXT_CLASSES,
  CHIP_SUBTEXT_CLASSES,
  ChipButton,
  ChipContent,
  getCommandWithoutShellPrefix,
  getToolChipState,
  JsonBlock,
  stripAnsiSequences,
} from "../shared";
import { ToolCodePanel } from "../tool-output";
import { useChipExpansion } from "./use-chip-expansion";

export const RunCommandChip = ({
  defaultExpanded = false,
  onToolApproval,
  part,
}: ApprovalChipProps) => {
  const assistantT = useTranslations("assistant");
  const [expanded, setExpanded] = useChipExpansion(defaultExpanded);
  const output = part.output;
  const { state, isRunning, hasError, isApprovalRequested } =
    getToolChipState(part);
  const { command, commandType, outputText, status } = describeCommand(
    getToolCallSource(part),
  );
  const commandOutput = useMemo(
    () => (outputText === null ? null : stripAnsiSequences(outputText)),
    [outputText],
  );
  const hasRawOutput = output != null;
  const canExpand =
    !isApprovalRequested &&
    (hasError || hasRawOutput || !!command || !!commandOutput);

  const displayCommand = useMemo(() => {
    if (!command) {
      return null;
    }

    return getCommandWithoutShellPrefix(command);
  }, [command]);
  const displayLabel = displayCommand ?? commandType;

  return (
    <div className={expanded || isApprovalRequested ? "w-full" : undefined}>
      <div className="flex items-center gap-2">
        <ChipButton
          pending={isRunning || isApprovalRequested}
          hasError={hasError}
          canExpand={canExpand}
          expanded={expanded}
          onExpandedChange={setExpanded}
          aria-label={
            displayLabel ??
            (isRunning ? assistantT("running") : assistantT("command"))
          }
          tone="lime"
        >
          <TerminalIcon className="size-3.5 shrink-0" />
          {!isRunning ? (
            <>
              <span className="max-w-64 truncate font-medium">
                {displayLabel ?? assistantT("command")}
              </span>
              {status === "running" ? (
                <span className={CHIP_SUBTEXT_CLASSES}>
                  {assistantT("running")}
                </span>
              ) : null}
              {hasError ? (
                <span className={CHIP_ERROR_SUBTEXT_CLASSES}>
                  {assistantT("error")}
                </span>
              ) : null}
            </>
          ) : (
            <>
              {displayLabel ? (
                <span className="max-w-64 truncate font-medium">
                  {displayLabel}
                </span>
              ) : null}
              <span className={CHIP_SUBTEXT_CLASSES}>
                {assistantT("running")}
              </span>
            </>
          )}
        </ChipButton>
        <ApprovalStatusLabel approval={part.approval} state={state} />
      </div>
      <ActionApproval
        approval={part.approval}
        className="mt-2"
        onToolApproval={onToolApproval}
        state={state}
      >
        <span>
          {assistantT("allowRunning")}{" "}
          <code className="rounded bg-surface-50 dark:bg-surface-900 px-1 py-0.5 text-xs">
            {displayLabel ?? command ?? assistantT("commandLowercase")}
          </code>
          ?
        </span>
      </ActionApproval>
      {expanded && canExpand ? (
        <ChipContent hasError={hasError} tone="lime">
          {hasError ? (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-destructive-surface p-3 text-destructive text-xs">
              {part.errorText}
            </pre>
          ) : null}
          {command || commandOutput ? (
            <ToolCodePanel
              input={
                command
                  ? {
                      code: displayCommand ?? command,
                      label: assistantT("command"),
                      language: "bash",
                      unbounded: true,
                    }
                  : null
              }
              output={
                commandOutput
                  ? {
                      code: commandOutput,
                      label: assistantT("output"),
                      language: "log",
                    }
                  : null
              }
            />
          ) : hasRawOutput ? (
            <JsonBlock value={output} />
          ) : null}
        </ChipContent>
      ) : null}
    </div>
  );
};
