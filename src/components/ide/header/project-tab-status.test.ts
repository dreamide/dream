import assert from "node:assert/strict";
import type { UIMessage } from "ai";
import { test } from "vitest";
import {
  chatIsAwaitingAnswer,
  getAwaitingAnswerProjectIds,
  summarizeActivity,
} from "./project-tab-status";

const createQuestionPart = (
  overrides: Record<string, unknown> = {},
): UIMessage["parts"][number] =>
  ({
    approval: { id: "question-approval" },
    input: {
      questions: [
        {
          options: [{ label: "Yes" }, { label: "No" }],
          question: "Continue?",
        },
      ],
    },
    state: "approval-requested",
    toolCallId: "question-tool-call",
    toolName: "ask-user-question",
    type: "dynamic-tool",
    ...overrides,
  }) as UIMessage["parts"][number];

const createMessage = (
  id: string,
  role: UIMessage["role"],
  parts: UIMessage["parts"],
): UIMessage => ({ id, parts, role });

test("reports a pending final question as awaiting an answer", () => {
  assert.equal(
    chatIsAwaitingAnswer([
      createMessage("assistant-1", "assistant", [createQuestionPart()]),
    ]),
    true,
  );
});

test("recognizes completed question states", () => {
  assert.equal(
    chatIsAwaitingAnswer([
      createMessage("assistant-1", "assistant", [
        createQuestionPart({ state: "output-available" }),
      ]),
    ]),
    false,
  );
});

test("recognizes a recorded answer even when the provider state is stale", () => {
  assert.equal(
    chatIsAwaitingAnswer([
      createMessage("assistant-1", "assistant", [
        createQuestionPart({
          approval: {
            approved: true,
            id: "question-approval",
            reason: JSON.stringify({ answers: { question: "Yes" } }),
          },
        }),
      ]),
    ]),
    false,
  );
});

test("ignores a stale pending question after the conversation progresses", () => {
  assert.equal(
    chatIsAwaitingAnswer([
      createMessage("assistant-1", "assistant", [createQuestionPart()]),
      createMessage("assistant-2", "assistant", [
        { text: "Continuing with the answer.", type: "text" },
      ]),
    ]),
    false,
  );
});

test("uses a newer pending question after earlier conversation progress", () => {
  assert.equal(
    chatIsAwaitingAnswer([
      createMessage("assistant-1", "assistant", [createQuestionPart()]),
      createMessage("user-1", "user", [{ text: "Yes", type: "text" }]),
      createMessage("assistant-2", "assistant", [
        createQuestionPart({
          approval: { id: "new-question-approval" },
          toolCallId: "new-question-tool-call",
        }),
      ]),
    ]),
    true,
  );
});

test("uses project activity when the pending chat streaming flag is missing", () => {
  const pendingChat = {
    deletedAt: null,
    id: "pending-chat",
    projectId: "project-1",
  };
  const otherStreamingChat = {
    deletedAt: null,
    id: "streaming-chat",
    projectId: "project-1",
  };

  assert.deepEqual(
    getAwaitingAnswerProjectIds({
      chats: [pendingChat, otherStreamingChat],
      messagesByChatId: {
        [pendingChat.id]: [
          createMessage("assistant-1", "assistant", [createQuestionPart()]),
        ],
      },
      streamingProjectIds: new Set(["project-1"]),
    }),
    new Set(["project-1"]),
  );
});

test("does not restore an amber state for a project with no active run", () => {
  assert.deepEqual(
    getAwaitingAnswerProjectIds({
      chats: [
        {
          deletedAt: null,
          id: "stale-chat",
          projectId: "project-1",
        },
      ],
      messagesByChatId: {
        "stale-chat": [
          createMessage("assistant-1", "assistant", [createQuestionPart()]),
        ],
      },
      streamingProjectIds: new Set(),
    }),
    new Set(),
  );
});

const activityOf = ({
  awaitingAnswer = [],
  completed = [],
  running = [],
}: {
  awaitingAnswer?: string[];
  completed?: string[];
  running?: string[];
}) => ({
  awaitingAnswer: new Set(awaitingAnswer),
  completed: new Set(completed),
  running: new Set(running),
});

test("summarizeActivity puts waiting on the user before finished and running", () => {
  const activity = activityOf({
    awaitingAnswer: ["b"],
    completed: ["a"],
    running: ["b", "c"],
  });
  assert.equal(
    summarizeActivity(activity, ["a", "b", "c"], null),
    "awaitingAnswer",
  );
  assert.equal(summarizeActivity(activity, ["a", "c"], null), "completed");
  assert.equal(summarizeActivity(activity, ["c"], null), "running");
  assert.equal(summarizeActivity(activity, ["d"], null), null);
});

test("summarizeActivity does not announce a finished turn on the shown Project", () => {
  const activity = activityOf({ completed: ["shown"], running: ["other"] });
  assert.equal(summarizeActivity(activity, ["shown"], "shown"), null);
  assert.equal(
    summarizeActivity(activity, ["shown", "other"], "shown"),
    "running",
  );
});

test("summarizeActivity still announces the shown Project waiting on the user", () => {
  const activity = activityOf({ awaitingAnswer: ["shown"] });
  assert.equal(
    summarizeActivity(activity, ["shown"], "shown"),
    "awaitingAnswer",
  );
});
