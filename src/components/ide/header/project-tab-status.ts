import type { UIMessage } from "ai";
import type { ChatConfig } from "@/types/ide";
import { getToolKind, isToolLikePart } from "../assistant-message-tools";

const COMPLETED_ASK_USER_QUESTION_STATES = new Set([
  "approval-responded",
  "output-available",
  "output-denied",
  "output-error",
]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasAskUserQuestionPrompt = (input: unknown) =>
  isRecord(input) &&
  Array.isArray(input.questions) &&
  input.questions.some(
    (question) =>
      isRecord(question) &&
      typeof question.question === "string" &&
      question.question.trim().length > 0 &&
      Array.isArray(question.options) &&
      question.options.some(
        (option) => isRecord(option) && typeof option.label === "string",
      ),
  );

const hasAnswerPayload = (value: unknown) =>
  isRecord(value) &&
  isRecord(value.answers) &&
  Object.keys(value.answers).length > 0;

const hasApprovalAnswer = (reason: unknown) => {
  if (typeof reason !== "string" || !reason.trim()) {
    return false;
  }

  try {
    return hasAnswerPayload(JSON.parse(reason));
  } catch {
    return false;
  }
};

const getAskUserQuestionAwaitingState = (
  part: UIMessage["parts"][number],
): boolean | null => {
  if (
    !isToolLikePart(part) ||
    getToolKind(part) !== "question" ||
    !hasAskUserQuestionPrompt(part.input)
  ) {
    return null;
  }

  const approvalId =
    part.approval?.id ??
    (typeof part.toolCallId === "string" ? part.toolCallId : null);
  if (!approvalId) {
    return null;
  }

  const state = typeof part.state === "string" ? part.state : "input-streaming";
  const hasAnswer =
    part.approval?.approved === true ||
    hasApprovalAnswer(part.approval?.reason) ||
    hasAnswerPayload(part.input) ||
    hasAnswerPayload(part.output);

  return !hasAnswer && !COMPLETED_ASK_USER_QUESTION_STATES.has(state);
};

const isAssistantProgressPart = (part: UIMessage["parts"][number]) => {
  if (part.type === "step-start" || isToolLikePart(part)) {
    return true;
  }

  return (
    "text" in part &&
    typeof part.text === "string" &&
    part.text.trim().length > 0
  );
};

export const chatIsAwaitingAnswer = (messages: UIMessage[]) => {
  for (
    let messageIndex = messages.length - 1;
    messageIndex >= 0;
    messageIndex--
  ) {
    const message = messages[messageIndex];
    if (message.role === "user") {
      return false;
    }

    if (message.role !== "assistant") {
      continue;
    }

    for (
      let partIndex = message.parts.length - 1;
      partIndex >= 0;
      partIndex--
    ) {
      const part = message.parts[partIndex];
      const partAwaitingState = getAskUserQuestionAwaitingState(part);
      if (partAwaitingState !== null) {
        return partAwaitingState;
      }
      if (isAssistantProgressPart(part)) {
        return false;
      }
    }
  }

  return false;
};

export const getAwaitingAnswerProjectIds = ({
  chats,
  awaitingAnswerChatIds,
  messagesByChatId,
  streamingProjectIds,
}: {
  chats: Pick<ChatConfig, "deletedAt" | "id" | "projectId">[];
  awaitingAnswerChatIds?: Record<string, boolean>;
  messagesByChatId?: Record<string, UIMessage[]>;
  streamingProjectIds: ReadonlySet<string>;
}) =>
  new Set(
    chats
      .filter(
        (chat) =>
          chat.deletedAt === null &&
          streamingProjectIds.has(chat.projectId) &&
          (awaitingAnswerChatIds
            ? Boolean(awaitingAnswerChatIds[chat.id])
            : chatIsAwaitingAnswer(messagesByChatId?.[chat.id] ?? [])),
      )
      .map((chat) => chat.projectId),
  );

/** Which Projects have a chat in each state, by Project id. */
export interface ProjectActivity {
  /** A running chat is waiting on the user's answer. */
  awaitingAnswer: ReadonlySet<string>;
  /** A chat finished a turn the user has not seen yet. */
  completed: ReadonlySet<string>;
  /** A chat is running, here or on its Host. */
  running: ReadonlySet<string>;
}

/** The one state a group of Projects announces, most urgent first. */
export type ActivitySummary = "awaitingAnswer" | "completed" | "running" | null;

/**
 * What a group of Projects announces: one waiting on the user outranks one
 * that finished unseen, which outranks one still running. `shownId` is the
 * Project on screen, whose finished turn has nothing to announce.
 */
export const summarizeActivity = (
  activity: ProjectActivity,
  projectIds: Iterable<string>,
  shownId: string | null,
): ActivitySummary => {
  let completed = false;
  let running = false;
  for (const id of projectIds) {
    if (activity.awaitingAnswer.has(id)) return "awaitingAnswer";
    if (id !== shownId && activity.completed.has(id)) completed = true;
    if (activity.running.has(id)) running = true;
  }
  return completed ? "completed" : running ? "running" : null;
};
