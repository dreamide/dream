import { createCommandOutput } from "./codex-command-output.js";
import { buildFileChangeOutput } from "./codex-file-change.js";
import {
  createSubagentTracker,
  isSpawnAgentToolItem,
} from "./codex-subagents.js";

const describeImageFailure = (failure) => {
  if (failure?.type !== "usageLimitExceeded") {
    return "Codex could not create the image.";
  }
  const resetsAt = Number(failure.resetsAt);
  return resetsAt > 0
    ? `Codex image limit reached. It resets ${new Date(resetsAt * 1000).toLocaleString()}.`
    : "Codex image limit reached.";
};

export function createNotificationHandler({
  turn,
  life,
  projectPath,
  root,
  goals,
}) {
  const agents = createSubagentTracker(turn);
  const commandOutputs = createCommandOutput();
  const pendingToolCompletions = new Set();
  const trackToolCompletion = (completion) => {
    pendingToolCompletions.add(completion);
    completion
      .catch((error) => {
        console.error("[codex app-server tool completion]", error);
      })
      .finally(() => {
        pendingToolCompletions.delete(completion);
      });
  };

  const waitForPendingToolCompletions = async () => {
    while (pendingToolCompletions.size > 0) {
      await Promise.allSettled([...pendingToolCompletions]);
    }
  };

  const ensureCommandToolStarted = (item) =>
    turn.toolStart({
      input: {
        command: item.command ?? "",
        cwd: item.cwd ?? null,
        reason: item.reason ?? null,
      },
      title: "Command",
      toolCallId: item?.id,
      toolName: "runCommand",
    });

  const ensureFileToolStarted = (item) =>
    turn.toolStart({
      input: {
        changes: item.changes ?? [],
        reason: item.reason ?? null,
      },
      title: "File change",
      toolCallId: item?.id,
      toolName: "writeFile",
    });

  // The prompt Codex wrote is known only once the image is done.
  const ensureImageToolStarted = (item) =>
    turn.toolStart({
      input: { prompt: item.revisedPrompt || null },
      title: "Create image",
      toolCallId: item?.id,
      toolName: "generateImage",
    });

  /** `item.result` is the image itself, as base64: never written to the turn. */
  const completeImage = (item) => {
    ensureImageToolStarted(item);
    if (item.failure || !item.savedPath) {
      turn.toolError(item.id, describeImageFailure(item.failure));
      return;
    }
    turn.imageOutput(item.id, {
      path: item.savedPath,
      prompt: item.revisedPrompt || null,
    });
  };

  const completeToolCall = async (item) => {
    if (!item?.id) {
      return;
    }

    if (item.type === "commandExecution") {
      ensureCommandToolStarted(item);
      turn.toolOutput(item.id, {
        command: item.command ?? "",
        durationMs: item.durationMs ?? null,
        exitCode: typeof item.exitCode === "number" ? item.exitCode : null,
        output: commandOutputs.take(item),
        status: item.status ?? "completed",
      });
      return;
    }

    if (item.type === "imageGeneration") {
      completeImage(item);
      return;
    }

    if (isSpawnAgentToolItem(item)) {
      agents.completeSpawn(item);
      return;
    }

    if (item.type === "fileChange") {
      ensureFileToolStarted(item);
      const output = await buildFileChangeOutput({ item, projectPath });
      if (life.ended) {
        return;
      }

      turn.toolOutput(item.id, output);
    }
  };

  function startItem(item) {
    if (item.type === "contextCompaction") {
      turn.compaction(item.id, "compacting");
      return;
    }
    if (turn.todosFromTool(item)) {
      return;
    }

    if (item.type === "commandExecution") {
      ensureCommandToolStarted(item);
    } else if (item.type === "fileChange") {
      ensureFileToolStarted(item);
    } else if (item.type === "imageGeneration") {
      ensureImageToolStarted(item);
    } else if (isSpawnAgentToolItem(item)) {
      agents.startSpawn(item);
    } else if (item.type === "subAgentActivity") {
      agents.startActivity(item);
    } else if (item.type === "agentMessage") {
      turn.text("", item.id);
    } else if (item.type === "reasoning") {
      turn.reasoning("", item.id);
    }
    return;
  }
  function completeItem(item) {
    if (item.type === "contextCompaction") {
      turn.compaction(item.id, "compacted");
      return;
    }
    if (turn.todosFromTool(item)) {
      return;
    }

    if (item.type === "agentMessage") {
      turn.endText(item.id, "text");
    } else if (
      item.type === "exitedReviewMode" &&
      typeof item.review === "string" &&
      item.review.trim()
    ) {
      turn.text(item.review, item.id);
      turn.endText(item.id, "text");
    } else if (item.type === "reasoning") {
      if (Array.isArray(item.summary) && item.summary.length > 0) {
        turn.reasoning(item.summary.join("\n"), item.id);
      }
      turn.endText(item.id, "reasoning");
    } else if (
      item.type === "subAgentActivity" &&
      item.kind === "interrupted"
    ) {
      agents.startActivity(item);
      agents.complete({
        errorText: "Agent task was interrupted.",
        threadId: item.agentThreadId,
      });
    } else if (item.type !== "subAgentActivity") {
      trackToolCompletion(completeToolCall(item));
    } else {
      agents.startActivity(item);
    }
  }
  return (message) => {
    const { method, params } = message;
    if (!method) {
      return;
    }

    if (method === "turn/plan/updated") {
      turn.todos(params);
      return;
    }

    if (method === "rawResponseItem/completed") {
      turn.todosFromTool(params?.item);
      return;
    }

    if (
      method === "thread/started" &&
      params?.thread?.id &&
      params.thread.parentThreadId
    ) {
      agents.remember(params.thread);
      return;
    }

    if (method === "thread/status/changed" && params?.threadId) {
      agents.status(params);
      return;
    }

    if (method === "thread/closed" && params?.threadId) {
      agents.complete({
        output: "Agent task closed.",
        threadId: params.threadId,
      });
      return;
    }

    if (method === "thread/started" && params?.thread?.id) {
      turn.session(params.thread.id);
      return;
    }

    if (
      method === "thread/goal/updated" &&
      params?.threadId === root.threadId &&
      params.goal
    ) {
      goals.update(params.goal);
      return;
    }

    if (
      method === "turn/started" &&
      params?.threadId === root.threadId &&
      params?.turn?.id
    ) {
      root.turnId = params.turn.id;

      goals.turnStarted();
      return;
    }

    if (method === "item/started" && params?.item) {
      return startItem(params.item);
    }

    if (method === "item/agentMessage/delta" && params?.itemId) {
      turn.text(params.delta ?? "", params.itemId);
      return;
    }

    if (method === "item/reasoning/textDelta" && params?.itemId) {
      turn.reasoning(params.delta ?? "", params.itemId);
      return;
    }

    if (method === "item/commandExecution/outputDelta" && params?.itemId) {
      commandOutputs.append(params);
      return;
    }

    if (method === "item/completed" && params?.item) {
      return completeItem(params.item);
    }

    if (method === "turn/completed" && params?.turn) {
      if (!root.threadId || params.threadId !== root.threadId) {
        return;
      }

      const turnResult = params.turn;

      goals.turnCompleted();
      turn.metadata({ nativeTurnId: turnResult.id });
      if (turnResult.status === "failed") {
        const turnError = new Error(
          turnResult.error?.message ||
            turnResult.error?.additionalDetails ||
            "Codex turn failed.",
        );
        life.fail(turnError);
        return;
      }

      void (async () => {
        await waitForPendingToolCompletions();

        agents.closeAll();
        goals.settle();
      })();
    }
  };
}
