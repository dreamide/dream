import { formatApprovalId } from "@dream/protocol/agent-turn-contract.js";
import {
  CheckIcon,
  CircleQuestionMarkIcon,
  ClockIcon,
  MapIcon,
  WrenchIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useEffect, useId, useState } from "react";
import type { BundledLanguage } from "shiki";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ai-elements/code-block";
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from "@/components/ai-elements/reasoning";
import type { ToolPart } from "@/components/ai-elements/tool";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  getToolKind,
  getToolName,
  isRedundantDirectWebToolSearchPart,
  isToolLikePart,
  type MessagePart,
  type ToolLikePart,
} from "../assistant-message-tools";
import { isTodoListPart } from "../chat/todo-list";
import { stringifyPart } from "../ide-state";
import {
  ActionApproval,
  CHIP_SUBTEXT_CLASSES,
  ChipButton,
  ChipContent,
  formatToolName,
  getStringFromPaths,
  isRecord,
  isString,
  RUN_COMMAND_HEADER_CLASSES,
  StreamingMessageResponse,
  type ToolApprovalHandler,
} from "./shared";

const getGenericToolOutputCode = (part: ToolLikePart) => {
  const hasError = isString(part.errorText) && part.errorText.length > 0;

  if (hasError) {
    return {
      code: part.errorText ?? "",
      labelKey: "error" as const,
      language: "log" as BundledLanguage,
    };
  }

  if (part.output == null) {
    return null;
  }

  return {
    code: isString(part.output) ? part.output : stringifyPart(part.output),
    labelKey: "result" as const,
    language: isString(part.output)
      ? ("log" as BundledLanguage)
      : ("json" as BundledLanguage),
  };
};

const GenericToolCodeSection = ({
  code,
  label,
  language,
  maxHeightClassName,
}: {
  code: string;
  label: string;
  language: BundledLanguage;
  maxHeightClassName: string;
}) => {
  return (
    <CodeBlock
      className={cn(
        maxHeightClassName,
        "flex flex-col rounded-none border-0 [&>div:last-child]:min-h-0 [&>div:last-child]:flex-1 [&_pre]:text-xs",
      )}
      code={code}
      language={language}
      style={{ contentVisibility: "visible" }}
    >
      <CodeBlockHeader className={RUN_COMMAND_HEADER_CLASSES}>
        <CodeBlockTitle>
          <CodeBlockFilename>{label}</CodeBlockFilename>
        </CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton className="h-7 w-7 [&_svg]:size-3" />
        </CodeBlockActions>
      </CodeBlockHeader>
    </CodeBlock>
  );
};

type AskUserQuestionOption = {
  description: string;
  label: string;
  value?: string;
};

type AskUserQuestionItem = {
  header: string;
  id: string;
  multiSelect: boolean;
  options: AskUserQuestionOption[];
  question: string;
  writeInLabel?: string;
};

type AskUserQuestionSummaryItem = {
  answer: string;
  question: string;
};

const askUserQuestionAnswerCache = new Map<string, Record<string, string>>();

const getAskUserQuestions = (
  input: unknown,
  fallbackHeader: string,
): AskUserQuestionItem[] => {
  if (!isRecord(input) || !Array.isArray(input.questions)) {
    return [];
  }

  return input.questions.flatMap((question): AskUserQuestionItem[] => {
    if (!isRecord(question) || !Array.isArray(question.options)) {
      return [];
    }

    const questionText = isString(question.question) ? question.question : "";
    const header = isString(question.header) ? question.header : fallbackHeader;
    if (!questionText) {
      return [];
    }
    const id =
      isString(question.id) && question.id.trim()
        ? question.id.trim()
        : questionText;

    const options = question.options.flatMap(
      (option): AskUserQuestionOption[] => {
        if (!isRecord(option) || !isString(option.label)) {
          return [];
        }

        return [
          {
            description: isString(option.description) ? option.description : "",
            label: option.label,
            value: isString(option.value) ? option.value : undefined,
          },
        ];
      },
    );

    if (options.length === 0) {
      return [];
    }

    return [
      {
        header,
        id,
        multiSelect: question.multiSelect === true,
        options,
        question: questionText,
        writeInLabel: isString(question.writeInLabel)
          ? question.writeInLabel
          : undefined,
      },
    ];
  });
};

const getAnswerMapFromValue = (
  value: unknown,
): Record<string, string> | null => {
  if (!isRecord(value)) {
    return null;
  }

  const answers = isRecord(value.answers) ? value.answers : value;
  const answerEntries = Object.entries(answers).flatMap(([key, answer]) => {
    if (isString(answer)) {
      return [[key, answer] as const];
    }

    if (Array.isArray(answer)) {
      const labels = answer.filter(isString);
      return labels.length > 0 ? [[key, labels.join(", ")] as const] : [];
    }

    return [];
  });

  return answerEntries.length > 0 ? Object.fromEntries(answerEntries) : null;
};

const getAnswerMapFromJson = (
  value: unknown,
): Record<string, string> | null => {
  if (!isString(value) || value.trim().length === 0) {
    return null;
  }

  try {
    return getAnswerMapFromValue(JSON.parse(value));
  } catch {
    return null;
  }
};

const getAnswerMapFromClaudeOutputText = (
  value: unknown,
): Record<string, string> | null => {
  if (!isString(value)) {
    return null;
  }

  const answerEntries = [...value.matchAll(/"([^"]+)"="([^"]*)"/g)].map(
    ([, question, answer]) => [question, answer] as const,
  );

  return answerEntries.length > 0 ? Object.fromEntries(answerEntries) : null;
};

const getAskUserQuestionAnswerMap = (
  part: ToolLikePart,
  approvalId: string | null,
): Record<string, string> => {
  return (
    (approvalId ? askUserQuestionAnswerCache.get(approvalId) : null) ??
    getAnswerMapFromJson(part.approval?.reason) ??
    getAnswerMapFromValue(part.input) ??
    getAnswerMapFromValue(part.output) ??
    getAnswerMapFromJson(part.output) ??
    getAnswerMapFromClaudeOutputText(part.output) ??
    {}
  );
};

const getAskUserQuestionSummary = (
  questions: AskUserQuestionItem[],
  part: ToolLikePart,
  approvalId: string | null,
): AskUserQuestionSummaryItem[] => {
  const answerMap = getAskUserQuestionAnswerMap(part, approvalId);
  const answerValues = Object.values(answerMap).filter(
    (answer) => answer.length > 0,
  );

  const summaries = questions.flatMap((question) => {
    const answer = answerMap[question.id] ?? answerMap[question.question];
    return answer
      ? [
          {
            answer,
            question: question.question,
          },
        ]
      : [];
  });

  if (summaries.length > 0) {
    return summaries;
  }

  if (questions.length === 1 && answerValues.length === 1) {
    return [
      {
        answer: answerValues[0],
        question: questions[0].question,
      },
    ];
  }

  return Object.entries(answerMap).map(([question, answer]) => ({
    answer,
    question,
  }));
};

const AskUserQuestionSummary = ({
  items,
}: {
  items: AskUserQuestionSummaryItem[];
}) => {
  return (
    <div className="space-y-3 p-2 text-sm">
      {items.map((item) => (
        <div className="space-y-1" key={item.question}>
          <div className="text-foreground">{item.question}</div>
          <div className="text-muted-foreground">{item.answer}</div>
        </div>
      ))}
    </div>
  );
};

const AskUserQuestionApproval = ({
  approvalId,
  onToolApproval,
  questions,
}: {
  approvalId: string;
  onToolApproval: ToolApprovalHandler;
  questions: AskUserQuestionItem[];
}) => {
  const commonT = useTranslations("common");
  const writeInId = useId();
  const [selectedOptions, setSelectedOptions] = useState<
    Record<string, string[]>
  >({});
  const [writeInAnswers, setWriteInAnswers] = useState<Record<string, string>>(
    {},
  );

  const canSubmit = questions.every(
    ({ id }) => selectedOptions[id]?.length || writeInAnswers[id]?.trim(),
  );

  const submit = () => {
    const answers = Object.fromEntries(
      questions.map(({ id, options }) => {
        const labels = (selectedOptions[id] ?? []).map(
          (value) =>
            options.find((option) => (option.value ?? option.label) === value)
              ?.label ?? value,
        );
        const writeIn = writeInAnswers[id]?.trim();
        if (writeIn) {
          labels.push(writeIn);
        }
        return [id, labels.join(", ")];
      }),
    );
    const hasOptionValues = questions.some(({ options }) =>
      options.some((option) => option.value !== undefined),
    );
    const trimmedWriteIns = Object.fromEntries(
      Object.entries(writeInAnswers).map(([id, value]) => [id, value.trim()]),
    );
    askUserQuestionAnswerCache.set(approvalId, answers);
    onToolApproval({
      approved: true,
      id: approvalId,
      reason: JSON.stringify({
        answers,
        ...(hasOptionValues && {
          selectedOptions,
          writeInAnswers: trimmedWriteIns,
        }),
      }),
    });
  };

  const chooseOption = (
    { id, multiSelect }: AskUserQuestionItem,
    value: string,
  ) => {
    const current = selectedOptions[id] ?? [];
    if (!multiSelect) {
      setSelectedOptions({ ...selectedOptions, [id]: [value] });
      setWriteInAnswers({ ...writeInAnswers, [id]: "" });
      return;
    }
    const nextSelected = current.includes(value)
      ? current.filter((item) => item !== value)
      : [...current, value];
    setSelectedOptions({ ...selectedOptions, [id]: nextSelected });
  };

  return (
    <div className="mt-2 w-full rounded-md border border-surface-300 bg-background p-3 text-foreground text-sm dark:border-surface-700">
      <div className="space-y-3">
        {questions.map((question) => {
          const selected = selectedOptions[question.id] ?? [];

          return (
            <div className="space-y-2" key={question.id}>
              <div>
                <div className="font-medium">{question.question}</div>
                {question.header ? (
                  <div className="text-muted-foreground text-xs">
                    {question.header}
                  </div>
                ) : null}
              </div>
              <div className="space-y-2">
                {question.options.map((option, optionIndex) => {
                  const value = option.value ?? option.label;
                  const isSelected = selected.includes(value);

                  return (
                    <button
                      aria-pressed={isSelected}
                      className={cn(
                        "flex w-full items-start gap-3 rounded-md border px-3 py-2 text-left text-foreground",
                        isSelected &&
                          "border-border bg-surface-50 dark:bg-surface-900",
                        !isSelected &&
                          "border-transparent hover:bg-surface-50 dark:hover:bg-surface-900",
                      )}
                      key={value}
                      onClick={() => chooseOption(question, value)}
                      type="button"
                    >
                      <span className="shrink-0 font-medium text-muted-foreground text-sm">
                        {optionIndex + 1}.
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium text-sm">
                          {option.label}
                        </span>
                        {option.description ? (
                          <span className="block text-muted-foreground text-xs">
                            {option.description}
                          </span>
                        ) : null}
                      </span>
                      {isSelected ? (
                        <CheckIcon className="size-4 shrink-0 self-center text-primary" />
                      ) : (
                        <span className="size-4 shrink-0 self-center" />
                      )}
                    </button>
                  );
                })}
                {question.writeInLabel ? (
                  <label
                    className="block space-y-1 text-muted-foreground text-xs"
                    htmlFor={`${writeInId}-${question.id}`}
                  >
                    <span>{question.writeInLabel}</span>
                    <Input
                      id={`${writeInId}-${question.id}`}
                      value={writeInAnswers[question.id] ?? ""}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        setWriteInAnswers({
                          ...writeInAnswers,
                          [question.id]: value,
                        });
                        if (!question.multiSelect && value.trim()) {
                          setSelectedOptions({
                            ...selectedOptions,
                            [question.id]: [],
                          });
                        }
                      }}
                    />
                  </label>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <button
          className="h-8 rounded-md border px-3 text-sm"
          onClick={() =>
            onToolApproval({
              approved: false,
              id: approvalId,
            })
          }
          type="button"
        >
          {commonT("cancel")}
        </button>
        <button
          className="h-8 rounded-md border border-surface-300 bg-surface-200 px-3 text-foreground text-sm transition-colors hover:bg-surface-300 disabled:opacity-50 dark:border-surface-700 dark:bg-surface-800 dark:hover:bg-surface-700"
          disabled={!canSubmit}
          onClick={submit}
          type="button"
        >
          {commonT("submit")}
        </button>
      </div>
    </div>
  );
};

const GenericToolChip = ({
  onToolApproval,
  part,
}: {
  onToolApproval?: ToolApprovalHandler;
  part: ToolLikePart;
}) => {
  const assistantT = useTranslations("assistant");
  const uiT = useTranslations("ui");
  const [expanded, setExpanded] = useState(false);
  const toolName = getToolName(part);
  const toolKind = getToolKind(part);
  const isPlanModeTool = toolKind === "planMode";
  const isAskUserQuestion = toolKind === "question";
  const isScheduleTool = toolName.toLowerCase() === "schedule";
  const scheduleSummary =
    isScheduleTool && isRecord(part.input)
      ? typeof part.input.DurationSeconds === "number"
        ? `${part.input.DurationSeconds}s`
        : typeof part.input.CronExpression === "string" &&
            part.input.CronExpression.trim()
          ? part.input.CronExpression.trim()
          : null
      : null;
  const ToolIcon = isAskUserQuestion
    ? CircleQuestionMarkIcon
    : isScheduleTool
      ? ClockIcon
      : isPlanModeTool
        ? MapIcon
        : WrenchIcon;
  const tone = isAskUserQuestion || isScheduleTool ? "amber" : "slate";
  const state = (part.state ?? "input-streaming") as ToolPart["state"];
  const isRunning = state === "input-available" || state === "input-streaming";
  const isCompleted = state === "output-available" || state === "output-error";
  const hasError = isString(part.errorText) && part.errorText.length > 0;
  const hasParameters =
    !isAskUserQuestion && !isPlanModeTool && isRecord(part.input);
  const parametersCode = hasParameters
    ? JSON.stringify(part.input, null, 2)
    : null;
  const outputCode = isAskUserQuestion ? null : getGenericToolOutputCode(part);
  const toolStateLabel =
    (isAskUserQuestion || isScheduleTool) && state === "input-available"
      ? assistantT("waiting")
      : assistantT(`toolState.${state}`);
  const hasOutput = !isAskUserQuestion && (part.output != null || hasError);
  const approvalTitle =
    getStringFromPaths(part.input, [
      ["title"],
      ["displayName"],
      ["permission", "title"],
      ["permission", "displayName"],
    ]) ?? assistantT("allowTool", { tool: formatToolName(toolName) });
  const approvalDescription = getStringFromPaths(part.input, [
    ["description"],
    ["decisionReason"],
    ["blockedPath"],
    ["permission", "description"],
  ]);
  const askUserQuestions = isAskUserQuestion
    ? getAskUserQuestions(part.input, uiT("question"))
    : [];
  const askUserQuestionApprovalId =
    isAskUserQuestion && typeof part.toolCallId === "string"
      ? (part.approval?.id ??
        (toolName === "ask_question"
          ? null
          : formatApprovalId("anthropic", part.toolCallId)))
      : null;
  const askUserQuestionSummary = isAskUserQuestion
    ? getAskUserQuestionSummary(
        askUserQuestions,
        part,
        askUserQuestionApprovalId,
      )
    : [];
  const hasAskUserQuestionSummary = askUserQuestionSummary.length > 0;
  const shouldShowAskUserQuestionApproval =
    isAskUserQuestion &&
    askUserQuestions.length > 0 &&
    !!askUserQuestionApprovalId &&
    !!onToolApproval &&
    state !== "output-available" &&
    state !== "output-error" &&
    state !== "approval-responded" &&
    state !== "output-denied";
  const canExpandAskUserQuestion =
    isAskUserQuestion &&
    !shouldShowAskUserQuestionApproval &&
    hasAskUserQuestionSummary &&
    (isCompleted || state === "approval-responded");
  const canExpand =
    canExpandAskUserQuestion ||
    (!isAskUserQuestion &&
      (hasParameters || hasOutput || state === "approval-requested"));

  useEffect(() => {
    if (isCompleted && (!isAskUserQuestion || hasAskUserQuestionSummary)) {
      setExpanded(true);
    }
  }, [hasAskUserQuestionSummary, isCompleted, isAskUserQuestion]);

  return (
    <div
      className={
        expanded ||
        state === "approval-requested" ||
        shouldShowAskUserQuestionApproval
          ? "w-full"
          : undefined
      }
    >
      <div className="flex items-center gap-2">
        <ChipButton
          aria-label={formatToolName(toolName)}
          className={cn(
            canExpand && "cursor-pointer",
            isRunning && "animate-pulse",
          )}
          hasError={hasError}
          onClick={() => canExpand && setExpanded(!expanded)}
          tone={tone}
          type="button"
        >
          <ToolIcon className="size-3.5 shrink-0" />
          <span className="max-w-56 truncate font-medium">
            {formatToolName(toolName)}
          </span>
          {scheduleSummary ? (
            <span className={cn("max-w-36 truncate", CHIP_SUBTEXT_CLASSES)}>
              {scheduleSummary}
            </span>
          ) : null}
          <span className={CHIP_SUBTEXT_CLASSES}>{toolStateLabel}</span>
        </ChipButton>
      </div>

      {shouldShowAskUserQuestionApproval ? (
        <AskUserQuestionApproval
          approvalId={askUserQuestionApprovalId}
          onToolApproval={onToolApproval}
          questions={askUserQuestions}
        />
      ) : part.approval?.id && part.approval && onToolApproval ? (
        <ActionApproval
          approval={part.approval}
          className="mt-2"
          onToolApproval={onToolApproval}
          state={state}
        >
          <span className="space-y-1 text-sm">
            <span className="block">{approvalTitle}</span>
            {approvalDescription ? (
              <span className="block text-muted-foreground text-xs">
                {approvalDescription}
              </span>
            ) : null}
          </span>
        </ActionApproval>
      ) : null}

      {expanded ? (
        <ChipContent hasError={hasError} tone={tone}>
          {hasAskUserQuestionSummary ? (
            <AskUserQuestionSummary items={askUserQuestionSummary} />
          ) : parametersCode !== null || outputCode !== null ? (
            <div className="overflow-hidden rounded-md border bg-background">
              {parametersCode !== null ? (
                <GenericToolCodeSection
                  code={parametersCode}
                  label={assistantT("parameters")}
                  language="json"
                  maxHeightClassName="max-h-64"
                />
              ) : null}
              {parametersCode !== null && outputCode !== null ? (
                <div className="border-t" />
              ) : null}
              {outputCode !== null ? (
                <GenericToolCodeSection
                  code={outputCode.code}
                  label={assistantT(outputCode.labelKey)}
                  language={outputCode.language}
                  maxHeightClassName="max-h-96"
                />
              ) : null}
            </div>
          ) : null}
        </ChipContent>
      ) : null}
    </div>
  );
};

const AssistantMessagePartView = ({
  part,
  isStreaming = false,
  onToolApproval,
  projectPath,
  showReasoningSummaries = true,
}: {
  part: MessagePart;
  isStreaming?: boolean;
  onToolApproval?: ToolApprovalHandler;
  projectPath: string;
  showReasoningSummaries?: boolean;
}) => {
  const assistantT = useTranslations("assistant");
  if (isTodoListPart(part)) {
    return null;
  }

  if (isRedundantDirectWebToolSearchPart(part)) {
    return null;
  }

  if (part.type === "text") {
    return (
      <StreamingMessageResponse
        isStreaming={isStreaming}
        projectPath={projectPath}
        text={part.text}
      />
    );
  }

  if (part.type === "reasoning") {
    const hasReasoningText = part.text.trim().length > 0;

    // Hide when there's no content to show — the lull indicator in
    // ChatPanel already signals "working" during streaming.
    if (!showReasoningSummaries || !hasReasoningText) {
      return null;
    }

    return (
      <Reasoning
        className="my-3 w-full"
        defaultOpen={showReasoningSummaries}
        isStreaming={isStreaming}
        hasContent={hasReasoningText}
      >
        <ReasoningTrigger />
        <ReasoningContent>{part.text}</ReasoningContent>
      </Reasoning>
    );
  }

  if (part.type === "file") {
    const label = part.filename ?? part.url ?? assistantT("attachedFile");

    return (
      <Badge variant="secondary">
        {assistantT("fileLabel", { name: label })}
      </Badge>
    );
  }

  if (part.type === "source-url" || part.type === "source-document") {
    // Sources are grouped and rendered at the message level in chat-panel
    return null;
  }

  if (part.type === "step-start") {
    return null;
  }

  if (isToolLikePart(part)) {
    return <GenericToolChip onToolApproval={onToolApproval} part={part} />;
  }

  return (
    <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-surface-100 dark:bg-surface-900 p-3 text-xs">
      {stringifyPart(part)}
    </pre>
  );
};

/**
 * One assistant message part. Memoized: a live turn's finished parts keep
 * their identity across stream updates (chat/stable-messages.ts), so only
 * the part being written redraws.
 */
export const AssistantMessagePart = memo(AssistantMessagePartView);
AssistantMessagePart.displayName = "AssistantMessagePart";
