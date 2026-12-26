import { formatApprovalId } from "@dream/protocol/agent-turn-contract.js";
import type { UIMessage } from "ai";
import {
  getToolKind,
  isToolLikePart,
  type ToolLikePart,
} from "../assistant-message-tools";
import type { ToolApprovalResponder } from "./tool-call-groups";

type MessagePart = UIMessage["parts"][number];

const getAskUserQuestionApprovalPayload = (reason?: string) => {
  if (!reason) {
    return null;
  }

  try {
    const parsed = JSON.parse(reason);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !("answers" in parsed) ||
      !parsed.answers ||
      typeof parsed.answers !== "object"
    ) {
      return null;
    }

    return parsed as { answers: Record<string, unknown> };
  } catch {
    return null;
  }
};

const getAskUserQuestionApprovalId = (part: MessagePart) => {
  if (!isToolLikePart(part)) {
    return null;
  }

  return (
    part.approval?.id ??
    (typeof part.toolCallId === "string"
      ? formatApprovalId("anthropic", part.toolCallId)
      : null)
  );
};

const isAskUserQuestionPart = (part: MessagePart): part is ToolLikePart =>
  isToolLikePart(part) && getToolKind(part) === "question";

const getAskUserQuestionPayloadFromPart = (part: MessagePart) => {
  if (!isAskUserQuestionPart(part)) {
    return null;
  }

  const outputPayload =
    part.output &&
    typeof part.output === "object" &&
    !Array.isArray(part.output)
      ? (part.output as { answers?: unknown })
      : null;

  if (
    outputPayload?.answers &&
    typeof outputPayload.answers === "object" &&
    !Array.isArray(outputPayload.answers)
  ) {
    return { answers: outputPayload.answers as Record<string, unknown> };
  }

  return getAskUserQuestionApprovalPayload(part.approval?.reason);
};

// Preserve object identity for unaffected messages and whole transcripts.
const updateQuestions = (
  messages: UIMessage[],
  update: (part: ToolLikePart, id: string) => MessagePart,
) => {
  let changed = false;
  const next = messages.map((message) => {
    if (message.role !== "assistant") return message;
    let edited = false;
    const parts = message.parts.map((part) => {
      if (!isAskUserQuestionPart(part)) return part;
      const id = getAskUserQuestionApprovalId(part);
      const result = id === null ? part : update(part, id);
      if (result !== part) edited = true;
      return result;
    });
    if (!edited) return message;
    changed = true;
    return { ...message, parts };
  });
  return changed ? next : messages;
};

const answeredQuestion = (
  part: ToolLikePart,
  id: string,
  payload: { answers: Record<string, unknown> },
  reason: { reason?: string },
) =>
  ({
    ...part,
    approval: { ...(part.approval ?? { id }), approved: true, ...reason },
    input:
      part.input && typeof part.input === "object" && !Array.isArray(part.input)
        ? { ...part.input, ...payload }
        : part.input,
    output: payload,
    state: "output-available",
  }) as MessagePart;

/**
 * Carries answers the user already gave (found in `sourceMessages`) over to
 * `messages`, so stream updates and persisted history merges do not reset an
 * answered question back to pending. Already synchronized parts retain their
 * references to avoid redundant transcript flushes.
 */
export const preserveAskUserQuestionAnswers = (
  messages: UIMessage[],
  sourceMessages: UIMessage[],
) => {
  const answersByApprovalId = new Map<
    string,
    { answers: Record<string, unknown>; reason?: string }
  >();

  for (const message of sourceMessages) {
    for (const part of message.parts) {
      const approvalId = getAskUserQuestionApprovalId(part);
      const payload = getAskUserQuestionPayloadFromPart(part);
      if (approvalId && payload) {
        answersByApprovalId.set(approvalId, {
          ...payload,
          reason: isToolLikePart(part) ? part.approval?.reason : undefined,
        });
      }
    }
  }

  if (answersByApprovalId.size === 0) {
    return messages;
  }

  return updateQuestions(messages, (part, approvalId) => {
    const payload = approvalId ? answersByApprovalId.get(approvalId) : null;
    if (!approvalId || !payload) {
      return part;
    }

    const currentPayload = getAskUserQuestionPayloadFromPart(part);
    if (
      part.state === "output-available" &&
      part.approval?.approved === true &&
      currentPayload?.answers === payload.answers &&
      (!payload.reason || part.approval.reason === payload.reason)
    ) {
      return part;
    }

    return answeredQuestion(
      part,
      approvalId,
      { answers: payload.answers },
      payload.reason ? { reason: payload.reason } : {},
    );
  });
};

/** Returns the same reference when `response` answers no question. */
export const addAskUserQuestionAnswerToMessages = (
  messages: UIMessage[],
  response: Parameters<ToolApprovalResponder>[0],
) => {
  if (!response.approved) {
    return messages;
  }

  const approvalPayload = getAskUserQuestionApprovalPayload(response.reason);
  if (!approvalPayload) {
    return messages;
  }

  return updateQuestions(messages, (part, id) =>
    id === response.id
      ? answeredQuestion(part, id, approvalPayload, { reason: response.reason })
      : part,
  );
};
