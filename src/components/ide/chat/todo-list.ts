import type {
  ChatQueueResponse,
  ChatRunSummary,
} from "@dream/protocol/types/catalog.js";
import type { UIMessage } from "ai";
import {
  describeOrchestration,
  getToolCallSource,
  getToolKind,
  isToolLikePart,
} from "../assistant-message-tools";

export type ChatTodoStatus =
  | "pending"
  | "inProgress"
  | ChatRunSummary["status"];

export interface ChatTodoItem {
  delegated?: boolean;
  error?: string | null;
  description: string | null;
  id: string;
  status: ChatTodoStatus;
  text: string;
}

export interface ChatTodoSummary {
  completedCount: number;
  currentCount: number;
  currentTaskNumber: number;
  todos: ChatTodoItem[];
  totalCount: number;
}

const TODO_DATA_PART_TYPES = new Set(["data-todos", "data-todo-list"]);
const TODO_ARRAY_KEYS = [
  "todos",
  "tasks",
  "items",
  "plan",
  "steps",
  "entries",
  "data",
  "input",
  "arguments",
  "args",
  "result",
] as const;
const TODO_TEXT_KEYS = [
  "step",
  "content",
  "subject",
  "title",
  "task",
  "text",
  "label",
  "name",
] as const;
const TODO_DESCRIPTION_KEYS = [
  "description",
  "details",
  "detail",
  "note",
] as const;
const TODO_STATUS_KEYS = ["status", "state"] as const;
const TASK_RESULT_TEXT_KEYS = ["message", "result", "summary", "text"] as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const getStringValue = (
  record: Record<string, unknown>,
  keys: readonly string[],
) => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }

  return null;
};

const getIdValue = (
  record: Record<string, unknown>,
  keys: readonly string[],
) => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }

  return null;
};

const normalizeTaskId = (value: string | null) => {
  if (!value) {
    return null;
  }

  const trimmed = value.trim();
  return /^\d+$/.test(trimmed) ? `task-${trimmed}` : trimmed;
};

const normalizeTodoStatus = (value: unknown): ChatTodoStatus => {
  if (typeof value === "boolean") {
    return value ? "completed" : "pending";
  }

  const normalized =
    typeof value === "string"
      ? value.replace(/[\s_-]+/g, "").toLowerCase()
      : "";

  if (
    normalized === "completed" ||
    normalized === "complete" ||
    normalized === "done" ||
    normalized === "success"
  ) {
    return "completed";
  }

  if (
    normalized === "inprogress" ||
    normalized === "current" ||
    normalized === "active" ||
    normalized === "running"
  ) {
    return "inProgress";
  }

  return "pending";
};

const normalizeTodoItem = (
  value: unknown,
  index: number,
): ChatTodoItem | null => {
  if (typeof value === "string") {
    const text = value.trim();
    return text
      ? {
          description: null,
          id: `todo-${index}`,
          status: "pending",
          text,
        }
      : null;
  }

  if (!isRecord(value)) {
    return null;
  }

  const text = getStringValue(value, TODO_TEXT_KEYS);
  const description = getStringValue(value, TODO_DESCRIPTION_KEYS);
  const fallbackText = description ?? null;
  const id = getIdValue(value, ["id", "taskId", "task_id"]) ?? `todo-${index}`;
  const statusValue =
    TODO_STATUS_KEYS.map((key) => value[key]).find(
      (candidate) => candidate !== undefined,
    ) ?? value.completed;

  if (!text && !fallbackText) {
    return null;
  }

  return {
    description: text ? description : null,
    id,
    status: normalizeTodoStatus(statusValue),
    text: text ?? fallbackText ?? "",
  };
};

export const normalizeChatTodos = (value: unknown): ChatTodoItem[] | null => {
  const getTodoArrayFromValue = (
    candidate: unknown,
    depth = 0,
  ): unknown[] | null => {
    if (depth > 4) {
      return null;
    }

    if (typeof candidate === "string") {
      try {
        return getTodoArrayFromValue(JSON.parse(candidate), depth + 1);
      } catch {
        return null;
      }
    }

    if (Array.isArray(candidate)) {
      return candidate;
    }

    if (!isRecord(candidate)) {
      return null;
    }

    for (const key of TODO_ARRAY_KEYS) {
      const todos = getTodoArrayFromValue(candidate[key], depth + 1);
      if (todos) {
        return todos;
      }
    }

    return null;
  };

  const rawTodos = getTodoArrayFromValue(value);

  if (!rawTodos) {
    return null;
  }

  return rawTodos.flatMap((item, index) => {
    const normalized = normalizeTodoItem(item, index);
    return normalized ? [normalized] : [];
  });
};

export const isTaskCreateToolPart = (part: UIMessage["parts"][number]) =>
  getToolKind(part) === "taskCreate";

export const isTaskUpdateToolPart = (part: UIMessage["parts"][number]) =>
  getToolKind(part) === "taskUpdate";

const TODO_TOOL_KINDS = new Set(["taskCreate", "taskUpdate", "todo"]);

export const isTodoToolPart = (part: UIMessage["parts"][number]) =>
  TODO_TOOL_KINDS.has(getToolKind(part) ?? "");

export const isTodoListPart = (part: UIMessage["parts"][number]) =>
  (typeof part.type === "string" && TODO_DATA_PART_TYPES.has(part.type)) ||
  isTodoToolPart(part);

const getTodosFromPart = (
  part: UIMessage["parts"][number],
): ChatTodoItem[] | null => {
  if (typeof part.type === "string" && TODO_DATA_PART_TYPES.has(part.type)) {
    return "data" in part ? normalizeChatTodos(part.data) : null;
  }

  if (!isTodoToolPart(part)) {
    return null;
  }

  if ("input" in part) {
    const inputTodos = normalizeChatTodos(part.input);
    if (inputTodos) {
      return inputTodos;
    }
  }

  if ("output" in part) {
    return normalizeChatTodos(part.output);
  }

  return null;
};

const getTaskNumber = (value: unknown) => {
  if (typeof value !== "string") {
    return null;
  }

  const match = value.match(/\bTask\s*#(\d+)\b/i);
  return match?.[1] ?? null;
};

const getTaskCreateItemFromPart = (
  part: UIMessage["parts"][number],
  fallbackIndex: number,
): ChatTodoItem | null => {
  if (!isTaskCreateToolPart(part)) {
    return null;
  }

  if (
    "state" in part &&
    (part.state === "output-error" || part.state === "output-denied")
  ) {
    return null;
  }

  const input = "input" in part ? part.input : undefined;
  const output = "output" in part ? part.output : undefined;

  const inputRecord = isRecord(input) ? input : null;
  const outputRecord = isRecord(output) ? output : null;
  const subject = inputRecord
    ? getStringValue(inputRecord, TODO_TEXT_KEYS)
    : null;
  const description = inputRecord
    ? getStringValue(inputRecord, TODO_DESCRIPTION_KEYS)
    : null;
  const outputNumber = getTaskNumber(output);
  const id =
    normalizeTaskId(
      (inputRecord
        ? getIdValue(inputRecord, ["id", "taskId", "task_id"])
        : null) ??
        (outputRecord
          ? getIdValue(outputRecord, ["id", "taskId", "task_id"])
          : null),
    ) ??
    (outputNumber ? `task-${outputNumber}` : `task-create-${fallbackIndex}`);

  if (!subject) {
    return null;
  }

  return {
    description,
    id,
    status: "pending",
    text: subject,
  };
};

type TaskUpdate = {
  description?: string | null;
  id: string;
  status?: ChatTodoStatus;
  text?: string;
};

const getStatusValue = (record: Record<string, unknown> | null) => {
  if (!record) {
    return undefined;
  }

  return (
    TODO_STATUS_KEYS.map((key) => record[key]).find(
      (candidate) => candidate !== undefined,
    ) ?? record.completed
  );
};

const getStatusFromText = (value: string): ChatTodoStatus | undefined => {
  const normalized = value.replace(/[\s_-]+/g, "").toLowerCase();

  if (/\b(completed|complete|done|success)\b/i.test(value)) {
    return "completed";
  }
  if (
    normalized.includes("inprogress") ||
    normalized.includes("current") ||
    normalized.includes("active") ||
    normalized.includes("running")
  ) {
    return "inProgress";
  }
  if (normalized.includes("pending")) {
    return "pending";
  }

  return undefined;
};

const getStatusFromOutput = (value: unknown): ChatTodoStatus | undefined => {
  if (isRecord(value)) {
    const resultText = getStringValue(value, TASK_RESULT_TEXT_KEYS);
    return resultText ? getStatusFromText(resultText) : undefined;
  }

  if (typeof value !== "string") {
    return undefined;
  }

  return getStatusFromText(value);
};

const getTaskUpdateFromPart = (
  part: UIMessage["parts"][number],
): TaskUpdate | null => {
  if (!isTaskUpdateToolPart(part)) {
    return null;
  }

  if (
    "state" in part &&
    (part.state === "output-error" || part.state === "output-denied")
  ) {
    return null;
  }

  const input = "input" in part ? part.input : undefined;
  const output = "output" in part ? part.output : undefined;
  const inputRecord = isRecord(input) ? input : null;
  const outputRecord = isRecord(output) ? output : null;
  const outputNumber = getTaskNumber(output);
  const id = normalizeTaskId(
    (inputRecord
      ? getIdValue(inputRecord, ["id", "taskId", "task_id"])
      : null) ??
      (outputRecord
        ? getIdValue(outputRecord, ["id", "taskId", "task_id"])
        : null) ??
      outputNumber,
  );

  if (!id) {
    return null;
  }

  const statusValue =
    getStatusValue(inputRecord) ?? getStatusValue(outputRecord);
  const text = inputRecord ? getStringValue(inputRecord, TODO_TEXT_KEYS) : null;
  const description = inputRecord
    ? getStringValue(inputRecord, TODO_DESCRIPTION_KEYS)
    : null;

  return {
    id,
    ...(description !== null ? { description } : {}),
    ...(text !== null ? { text } : {}),
    status:
      statusValue !== undefined
        ? normalizeTodoStatus(statusValue)
        : getStatusFromOutput(output),
  };
};

const upsertTodo = (todos: ChatTodoItem[], nextTodo: ChatTodoItem) => {
  const existingIndex = todos.findIndex((todo) => todo.id === nextTodo.id);

  if (existingIndex === -1) {
    return [...todos, nextTodo];
  }

  return todos.map((todo, index) =>
    index === existingIndex ? { ...todo, ...nextTodo } : todo,
  );
};

const applyTaskUpdate = (todos: ChatTodoItem[], update: TaskUpdate) => {
  const existingIndex = todos.findIndex((todo) => todo.id === update.id);

  if (existingIndex === -1) {
    return [
      ...todos,
      {
        description: update.description ?? null,
        id: update.id,
        status: update.status ?? "pending",
        text: update.text ?? update.id.replace(/^task-(\d+)$/, "Task #$1"),
      },
    ];
  }

  return todos.map((todo, index) => {
    if (index !== existingIndex) {
      return todo;
    }

    return {
      ...todo,
      ...(update.description !== undefined
        ? { description: update.description }
        : {}),
      ...(update.status !== undefined ? { status: update.status } : {}),
      ...(update.text !== undefined ? { text: update.text } : {}),
    };
  });
};

/** Where the todo list stands after some of a transcript's parts. */
type TodoFold = {
  delegated: ChatTodoItem[];
  latestTodos: ChatTodoItem[];
  taskCreateIndex: number;
  taskCreateTodos: ChatTodoItem[];
};

const EMPTY_TODO_FOLD: TodoFold = {
  delegated: [],
  latestTodos: [],
  taskCreateIndex: 0,
  taskCreateTodos: [],
};

const foldMessageTodos = (fold: TodoFold, message: UIMessage): TodoFold => {
  let { delegated, latestTodos, taskCreateIndex, taskCreateTodos } = fold;
  for (const part of message.parts) {
    if (isToolLikePart(part) && getToolKind(part) === "orchestration") {
      const call = describeOrchestration(getToolCallSource(part));
      for (const row of call.rows) {
        if (!row.id) continue;
        const launch = call.operation === "delegate_task";
        const status = isRunStatus(row.status) ? row.status : undefined;
        if (!launch && !status) continue;
        const previous = delegated.find((task) => task.id === row.id);
        delegated = upsertTodo(delegated, {
          delegated: true,
          id: row.id,
          text:
            (launch && call.prompt) ||
            row.prompt ||
            previous?.text ||
            row.title ||
            "",
          description:
            (launch && call.model) ||
            row.model ||
            previous?.description ||
            null,
          status: status ?? previous?.status ?? "queued",
          error: status ? row.error : previous?.error,
        });
      }
      continue;
    }
    const taskCreateTodo = getTaskCreateItemFromPart(part, taskCreateIndex);
    if (taskCreateTodo) {
      taskCreateTodos = upsertTodo(taskCreateTodos, taskCreateTodo);
      latestTodos = taskCreateTodos;
      taskCreateIndex += 1;
      continue;
    }

    const taskUpdate = getTaskUpdateFromPart(part);
    if (taskUpdate) {
      taskCreateTodos = applyTaskUpdate(taskCreateTodos, taskUpdate);
      latestTodos = taskCreateTodos;
      continue;
    }

    const todos = getTodosFromPart(part);
    if (todos) {
      latestTodos = todos;
      taskCreateTodos = [];
    }
  }
  return { delegated, latestTodos, taskCreateIndex, taskCreateTodos };
};

function isRunStatus(value: string | null): value is ChatRunSummary["status"] {
  return (
    value === "queued" ||
    value === "running" ||
    value === "waiting" ||
    value === "completed" ||
    value === "failed" ||
    value === "interrupted" ||
    value === "cancelled"
  );
}

// A message's fold, remembered with the fold it started from: the same
// message after the same history folds the same way.
const messageTodoFolds = new WeakMap<
  UIMessage,
  { after: TodoFold; before: TodoFold }
>();

export const getLatestChatTodoSummary = (
  messages: UIMessage[],
  delegatedTasks?: ChatQueueResponse["delegatedTasks"],
): ChatTodoSummary => {
  let fold = EMPTY_TODO_FOLD;
  messages.forEach((message, index) => {
    // The last message may be the one a turn is still writing: never cached.
    if (index === messages.length - 1) {
      fold = foldMessageTodos(fold, message);
      return;
    }
    const cached = messageTodoFolds.get(message);
    if (cached?.before === fold) {
      fold = cached.after;
      return;
    }
    const after = foldMessageTodos(fold, message);
    messageTodoFolds.set(message, { after, before: fold });
    fold = after;
  });
  const delegated = new Map(fold.delegated.map((todo) => [todo.id, todo]));
  for (const task of delegatedTasks ?? []) {
    const receipt = delegated.get(task.id);
    delegated.set(task.id, {
      delegated: true,
      id: task.id,
      description: task.model ?? receipt?.description ?? null,
      error: task.error ?? receipt?.error,
      status: task.status,
      text: task.prompt || receipt?.text || task.title,
    });
  }
  const latestTodos = [...fold.latestTodos, ...delegated.values()];

  const completedCount = latestTodos.filter(
    (todo) => todo.status === "completed",
  ).length;
  const currentCount = latestTodos.filter(
    (todo) => todo.status === "inProgress" || todo.status === "running",
  ).length;
  const currentTaskIndex = latestTodos.findIndex(
    (todo) => todo.status === "inProgress",
  );
  const currentTaskNumber =
    delegated.size > 0 || currentTaskIndex === -1
      ? completedCount
      : currentTaskIndex + 1;

  return {
    completedCount,
    currentCount,
    currentTaskNumber,
    todos: latestTodos,
    totalCount: latestTodos.length,
  };
};
