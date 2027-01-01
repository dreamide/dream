import {
  getNonEmptyString,
  getString,
  isRecord,
  parseJsonObject,
} from "./codex-values.js";
import { getFirstString } from "./first-string.js";

const normalizeCollabAgentToolName = (tool) =>
  String(tool ?? "")
    .replace(/[\s_-]+/g, "")
    .toLowerCase();

export const isSpawnAgentToolItem = (item) =>
  (item?.type === "collabAgentToolCall" || item?.type === "dynamicToolCall") &&
  normalizeCollabAgentToolName(item.tool) === "spawnagent";

const getCollabAgentArguments = (item) => {
  if (isRecord(item?.arguments)) {
    return item.arguments;
  }

  return parseJsonObject(item?.arguments) ?? {};
};

const getCollabAgentStateEntries = (item) => {
  const args = getCollabAgentArguments(item);
  const states = isRecord(item?.agentsStates) ? item.agentsStates : {};
  const receiverThreadIds = Array.isArray(item?.receiverThreadIds)
    ? item.receiverThreadIds.filter((value) => typeof value === "string")
    : Array.isArray(args.receiverThreadIds)
      ? args.receiverThreadIds.filter((value) => typeof value === "string")
      : [];
  const threadIds = new Set([...receiverThreadIds, ...Object.keys(states)]);

  return [...threadIds].map((threadId) => {
    const state = isRecord(states[threadId]) ? states[threadId] : null;
    return {
      message: getString(state?.message),
      status:
        getString(state?.status) ??
        (item?.status === "failed" ? "errored" : "pendingInit"),
      threadId,
    };
  });
};

const formatAgentTaskName = (value) => {
  const name = getNonEmptyString(value);
  if (!name) {
    return null;
  }

  const formatted = name.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return formatted
    ? `${formatted.charAt(0).toUpperCase()}${formatted.slice(1)}`
    : null;
};

const getAgentPathTaskName = (agentPath) => {
  const normalizedPath = getNonEmptyString(agentPath)?.replace(/\\/g, "/");
  const pathName = normalizedPath?.split("/").filter(Boolean).at(-1);
  return pathName && pathName.toLowerCase() !== "root"
    ? formatAgentTaskName(pathName)
    : null;
};

const buildCollabAgentInput = (item) => {
  const args = getCollabAgentArguments(item);
  const taskName = getFirstString(args.task_name, args.taskName);
  return {
    description:
      getFirstString(
        args.description,
        formatAgentTaskName(taskName),
        item.description,
      ) ?? "Agent task",
    prompt:
      getString(item.prompt) ??
      getString(args.prompt) ??
      getString(args.message),
    subagent_type:
      getFirstString(
        args.subagent_type,
        args.subagentType,
        item.agentRole,
        item.role,
      ) ?? "general-purpose",
  };
};

const buildSubagentActivityInput = (item, thread = null) => ({
  description:
    getFirstString(
      getAgentPathTaskName(item?.agentPath),
      formatAgentTaskName(thread?.agentNickname),
      formatAgentTaskName(thread?.agentRole),
    ) ?? "Agent task",
  prompt: getString(thread?.preview),
  subagent_type:
    getFirstString(thread?.agentRole, item?.agentRole) ?? "general-purpose",
});

const buildCollabAgentOutput = (item) => {
  const entries = getCollabAgentStateEntries(item);
  if (entries.length === 0) {
    return `Agent task ${
      item.status === "failed" || item.success === false
        ? "failed"
        : "completed"
    }.`;
  }

  return entries
    .map(({ message, status, threadId }) => {
      const detail = message ? `: ${message}` : "";
      return `- ${threadId.slice(0, 8)} — ${status}${detail}`;
    })
    .join("\n");
};

export function createSubagentTracker(turn) {
  const activeSubagentToolCalls = new Set();
  const subagentThreadsById = new Map();
  const subagentToolCallIdsByThreadId = new Map();
  const getSubagentToolCallId = (threadId, fallbackId) => {
    const existingToolCallId = threadId
      ? subagentToolCallIdsByThreadId.get(threadId)
      : null;
    const toolCallId =
      existingToolCallId ??
      fallbackId ??
      (threadId ? `subagent-${threadId}` : null);
    if (threadId && toolCallId) {
      subagentToolCallIdsByThreadId.set(threadId, toolCallId);
    }

    return toolCallId;
  };

  const ensureAgentToolStarted = (toolCallId, input) => {
    if (
      turn.toolStart({
        input,
        title: "Agent task",
        toolCallId,
        toolName: "agent",
      })
    ) {
      activeSubagentToolCalls.add(toolCallId);
    }

    return toolCallId;
  };

  const ensureSpawnAgentToolStarted = (item, allowUnresolved = false) => {
    const threadId = getCollabAgentStateEntries(item).at(0)?.threadId;
    if (!threadId && !allowUnresolved) {
      return null;
    }

    const toolCallId = getSubagentToolCallId(
      threadId,
      allowUnresolved || threadId ? item?.id : null,
    );
    return ensureAgentToolStarted(toolCallId, buildCollabAgentInput(item));
  };

  const ensureSubagentActivityToolStarted = (item, thread = null) => {
    const threadId = getFirstString(item?.agentThreadId, thread?.id);
    const threadDetails =
      thread ?? (threadId ? subagentThreadsById.get(threadId) : null);
    const toolCallId = getSubagentToolCallId(
      threadId,
      threadId ? `subagent-${threadId}` : item?.id,
    );
    return ensureAgentToolStarted(
      toolCallId,
      buildSubagentActivityInput(item, threadDetails),
    );
  };

  const completeSubagentTool = ({
    errorText = null,
    output = "Agent task completed.",
    threadId,
    toolCallId: explicitToolCallId = null,
  }) => {
    const toolCallId =
      explicitToolCallId ??
      (threadId ? subagentToolCallIdsByThreadId.get(threadId) : null);
    if (!toolCallId || !activeSubagentToolCalls.has(toolCallId)) {
      return;
    }

    activeSubagentToolCalls.delete(toolCallId);
    if (errorText) {
      turn.toolError(toolCallId, errorText);
    } else {
      turn.toolOutput(toolCallId, output);
    }
  };

  return {
    startSpawn: ensureSpawnAgentToolStarted,
    startActivity: ensureSubagentActivityToolStarted,
    complete: completeSubagentTool,
    completeSpawn(item) {
      const toolCallId = ensureSpawnAgentToolStarted(item, true);
      const output = buildCollabAgentOutput(item);
      completeSubagentTool({
        errorText:
          item.status === "failed" || item.success === false ? output : null,
        output,
        toolCallId,
      });
    },
    closeAll() {
      for (const toolCallId of activeSubagentToolCalls) {
        completeSubagentTool({ toolCallId });
      }
    },
    remember(thread) {
      subagentThreadsById.set(thread.id, thread);
    },
    status(params) {
      const thread = subagentThreadsById.get(params.threadId);
      if (!subagentToolCallIdsByThreadId.has(params.threadId) && !thread) {
        return;
      }

      if (params.status?.type === "idle") {
        ensureSubagentActivityToolStarted(null, thread);
        completeSubagentTool({ threadId: params.threadId });
      } else if (params.status?.type === "systemError") {
        ensureSubagentActivityToolStarted(null, thread);
        completeSubagentTool({
          errorText: "Agent task failed.",
          threadId: params.threadId,
        });
      }
    },
  };
}
