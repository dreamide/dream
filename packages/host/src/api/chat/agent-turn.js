// The agent-turn writer.
//
// One implementation of what the chat client receives for a turn, whichever
// agent CLI produced it. A provider adapter translates its native events into
// calls on the small interface below; the writer owns the chunk shapes, the
// approval-id scheme, text buffering and part bookkeeping, session and usage
// metadata, the output cap, and error formatting. Adding a provider means
// writing a translator, not another copy of the contract.
//
//   turn.text(delta, id?) / turn.reasoning(delta, id?)   streamed prose
//   turn.endText(id, type?) / turn.closeText()           part boundaries
//   turn.toolStart / turn.toolOutput / turn.toolError    provider-run tools
//                                   (each stamped with its kind, see below)
//   turn.imageOutput(id, image)                          a tool made an image
//   turn.approval(...)                                   ask the user
//   turn.todos(payload) / turn.todosFromTool(item)       plan updates
//   turn.compaction(id, state)                           context compaction
//   turn.session(id, { resumed? }) / turn.usage(...)    message metadata
//                                   (`resumed`: how the turn started, once)
//   turn.merge(stream)                                   an AI SDK stream
//
// Everything is idempotent where a provider is likely to repeat itself: a
// tool started twice is written once, a completed tool stays completed.
//
// Every tool part says what it is: the writer stamps `toolMetadata.kind`
// (see @dream/protocol/tool-call.js) on each tool it writes, from the kind
// the adapter passes when it knows one natively, or else from the tool's
// name. Tools in a merged AI SDK stream (Claude's) are stamped the same way,
// so the transcript classifies a tool once, here, whatever produced it.

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { formatApprovalId } from "@dream/protocol/agent-turn-contract.js";
import { getToolKindForName, isToolKind } from "@dream/protocol/tool-call.js";
import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import { withTemporaryChatAttachments } from "../../host/chat-attachments.js";
import { waitForToolApproval } from "../tool-approvals.js";
import { formatStreamError } from "./errors.js";
import { createTurnLifetime } from "./turn-lifetime.js";
import { followTurnMessage } from "./turn-message.js";
import { createDeltaJoiner, createTurnStopBoundary } from "./turn-output.js";

export const DEFAULT_MAX_TEXT_CHARS = 250_000;

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const toFiniteNumber = (value) =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/**
 * Usage in the shape the client reads. Adapters report the four numbers
 * they know; an AI SDK usage object (Claude) passes through untouched.
 */
export const formatTurnUsage = (usage) => {
  if (!isRecord(usage)) {
    return null;
  }
  if (
    isRecord(usage.inputTokens) ||
    isRecord(usage.inputTokenDetails) ||
    isRecord(usage.outputTokenDetails)
  ) {
    return usage;
  }

  const inputTokens = toFiniteNumber(usage.inputTokens) ?? 0;
  const outputTokens = toFiniteNumber(usage.outputTokens) ?? 0;
  const reasoningTokens = toFiniteNumber(usage.reasoningTokens) ?? 0;
  const cacheReadTokens = toFiniteNumber(usage.cacheReadTokens) ?? 0;

  return {
    inputTokens,
    outputTokens,
    ...(cacheReadTokens ? { cachedInputTokens: cacheReadTokens } : {}),
    ...(cacheReadTokens ? { inputTokenDetails: { cacheReadTokens } } : {}),
    ...(reasoningTokens ? { reasoningTokens } : {}),
    ...(reasoningTokens ? { outputTokenDetails: { reasoningTokens } } : {}),
  };
};

// ── Plan (todo list) payloads ─────────────────────────────────────────

const TODO_ARRAY_KEYS = [
  "plan",
  "todos",
  "tasks",
  "items",
  "steps",
  "entries",
  "data",
  "input",
  "arguments",
  "args",
  "result",
];

const getArrayFromPayload = (payload, depth = 0) => {
  if (depth > 4) {
    return null;
  }

  if (typeof payload === "string") {
    try {
      return getArrayFromPayload(JSON.parse(payload), depth + 1);
    } catch {
      return null;
    }
  }

  if (Array.isArray(payload)) {
    return payload;
  }

  if (!isRecord(payload)) {
    return null;
  }

  for (const key of TODO_ARRAY_KEYS) {
    const todos = getArrayFromPayload(payload[key], depth + 1);
    if (todos) {
      return todos;
    }
  }

  return null;
};

export const isTodoToolName = (toolName) =>
  getToolKindForName(toolName) === "todo";

/**
 * The metadata a tool part is stamped with: its kind (see tool-call.js),
 * or none for a tool Dream renders generically.
 */
const getToolMetadata = (toolName, kind) => {
  const resolved = isToolKind(kind) ? kind : getToolKindForName(toolName);
  return resolved ? { kind: resolved } : undefined;
};

const STAMPED_TOOL_CHUNK_TYPES = new Set([
  "tool-input-start",
  "tool-input-available",
  "tool-input-error",
]);

/** Stamps the tool chunks of a merged stream with their kind. */
const stampToolKinds = () =>
  new TransformStream({
    transform(chunk, controller) {
      if (
        STAMPED_TOOL_CHUNK_TYPES.has(chunk?.type) &&
        !isToolKind(chunk.toolMetadata?.kind)
      ) {
        const toolMetadata = getToolMetadata(chunk.toolName);
        if (toolMetadata) {
          controller.enqueue({
            ...chunk,
            toolMetadata: { ...chunk.toolMetadata, ...toolMetadata },
          });
          return;
        }
      }
      controller.enqueue(chunk);
    },
  });

// ── The turn ──────────────────────────────────────────────────────────

/**
 * Builds a turn over an AI SDK UI-message stream writer. `streamAgentTurn`
 * is the normal entry point; this is exported for adapters that hand the
 * turn to SDK callbacks, and for tests.
 */
export const createAgentTurn = ({
  writer,
  provider,
  label = provider,
  model,
  modelSpeed = "standard",
  projectPath,
  responseMessageMetadata = {},
  abortSignal,
  maxTextChars = DEFAULT_MAX_TEXT_CHARS,
  chatId = null,
  runId = null,
  onSessionStart,
  onSessionId,
  images = null,
}) => {
  let sessionId = null;
  // What the host records about how the turn started (provider-session.js),
  // once the adapter reports it.
  let sessionStart = null;
  let streamedChars = 0;
  let textLimited = false;
  const activeParts = new Map();
  const closedParts = new Set();
  const autoPartIds = { reasoning: null, text: null };
  // Numbers auto parts so two opened in the same millisecond stay distinct.
  let autoPartCount = 0;
  const startedTools = new Set();
  const completedTools = new Set();

  const write = (chunk) => {
    writer.write(chunk);
  };

  const partKey = (type, id) => `${type}:${id}`;

  const openPart = (type, id) => {
    const key = partKey(type, id);
    if (closedParts.has(key)) {
      return false;
    }
    if (!activeParts.has(key)) {
      write({ id, type: `${type}-start` });
      activeParts.set(key, { id, type });
    }
    return true;
  };

  const closePart = (type, id) => {
    const key = partKey(type, id);
    if (!activeParts.has(key)) {
      return;
    }
    write({ id, type: `${type}-end` });
    activeParts.delete(key);
    closedParts.add(key);
    if (autoPartIds[type] === id) {
      autoPartIds[type] = null;
    }
  };

  const writeDeltaNow = (type, id, delta) => {
    if (!delta || textLimited || abortSignal?.aborted) {
      return;
    }
    const remaining = maxTextChars - streamedChars;
    const text = delta.length > remaining ? delta.slice(0, remaining) : delta;
    if (text && openPart(type, id)) {
      write({ delta: text, id, type: `${type}-delta` });
      streamedChars += text.length;
    }
    if (text.length < delta.length) {
      textLimited = true;
      closePart(type, id);
      const noticeId = `${provider}-output-limit`;
      openPart("text", noticeId);
      write({
        delta: `\n\n[${label} output stopped after ${maxTextChars.toLocaleString()} characters to keep Dream responsive.]`,
        id: noticeId,
        type: "text-delta",
      });
      closePart("text", noticeId);
    }
  };

  // Auto-id prose: consecutive deltas of one kind share a part, and
  // switching kind closes the other kind's part. Deltas are written as they
  // come; the output stage behind the writer joins them (turn-output.js).
  const writeAutoDelta = (type, delta) => {
    if (!delta || abortSignal?.aborted) {
      return;
    }
    const otherType = type === "text" ? "reasoning" : "text";
    if (autoPartIds[otherType]) {
      closePart(otherType, autoPartIds[otherType]);
    }
    if (!autoPartIds[type]) {
      autoPartCount += 1;
      autoPartIds[type] = `${provider}-${type}-${Date.now()}-${autoPartCount}`;
    }
    writeDeltaNow(type, autoPartIds[type], delta);
  };

  const prose = (type, delta, id) => {
    if (id) {
      writeDeltaNow(type, id, delta);
      return;
    }
    writeAutoDelta(type, delta);
  };

  const closeText = () => {
    for (const { id, type } of [...activeParts.values()]) {
      closePart(type, id);
    }
  };

  // Auto-id prose ends when a tool starts, so the tool renders after the
  // text it interrupts; provider-named parts end when the provider says so.
  const closeAutoParts = () => {
    for (const type of ["reasoning", "text"]) {
      if (autoPartIds[type]) {
        closePart(type, autoPartIds[type]);
      }
    }
  };

  const buildMetadata = (extra = {}) => ({
    provider,
    ...responseMessageMetadata,
    ...sessionStart,
    ...(sessionId
      ? {
          remoteConversationId: sessionId,
          remoteConversationModel: model,
          remoteConversationModelSpeed: modelSpeed,
          remoteConversationProjectPath: projectPath,
        }
      : {}),
    ...extra,
  });

  const metadata = (extra) => {
    write({ messageMetadata: buildMetadata(extra), type: "message-metadata" });
  };

  const toolStart = ({ input = {}, kind, title, toolCallId, toolName }) => {
    if (!toolCallId || startedTools.has(toolCallId)) {
      return false;
    }
    closeAutoParts();
    startedTools.add(toolCallId);
    const toolMetadata = getToolMetadata(toolName, kind);
    const base = {
      dynamic: true,
      providerExecuted: true,
      title: title || toolName,
      toolCallId,
      toolName,
      ...(toolMetadata ? { toolMetadata } : {}),
    };
    write({ ...base, type: "tool-input-start" });
    write({ ...base, input, type: "tool-input-available" });
    return true;
  };

  const toolOutput = (toolCallId, output) => {
    if (!toolCallId || completedTools.has(toolCallId)) {
      return false;
    }
    completedTools.add(toolCallId);
    write({
      dynamic: true,
      // The client requires this key even when the provider returns no value.
      // JSON would drop an undefined output from the stream.
      output: output ?? null,
      providerExecuted: true,
      toolCallId,
      type: "tool-output-available",
    });
    return true;
  };

  const toolError = (toolCallId, errorText) => {
    if (!toolCallId || completedTools.has(toolCallId)) {
      return false;
    }
    completedTools.add(toolCallId);
    write({
      dynamic: true,
      errorText: errorText || `${label} tool failed.`,
      providerExecuted: true,
      toolCallId,
      type: "tool-output-error",
    });
    return true;
  };

  const savingImages = new Set();

  /**
   * The output of a tool that made an image: `image.path` is where the agent
   * left it. In a collection the image is saved in the Project's folder
   * first, and the output names it there as `file`.
   */
  const imageOutput = (toolCallId, image) => {
    if (!images) return toolOutput(toolCallId, image);
    const saving = images
      .save(image.path, image.prompt)
      .then((file) => toolOutput(toolCallId, { ...image, file }))
      .catch((error) => {
        console.warn("[turn] Saving a created image failed.", error);
        toolError(toolCallId, "The image was created but could not be saved.");
      })
      .finally(() => savingImages.delete(saving));
    savingImages.add(saving);
    return true;
  };

  /**
   * Waits for the images still being saved, then reports those the agent put
   * in the folder without telling. Never rejects: it runs as a turn ends.
   */
  const finishImages = async () => {
    if (!images) return;
    await Promise.all(savingImages);
    try {
      for (const file of await images.findNew()) {
        const toolCallId = `image-${randomUUID()}`;
        toolStart({
          title: "Create image",
          toolCallId,
          toolName: "generateImage",
        });
        toolOutput(toolCallId, { file });
      }
    } catch (error) {
      console.warn("[turn] Looking for created images failed.", error);
    }
  };

  return {
    get aborted() {
      return abortSignal?.aborted === true;
    },
    get signal() {
      return abortSignal;
    },
    get sessionId() {
      return sessionId;
    },
    get textLimited() {
      return textLimited;
    },

    text: (delta, id) => prose("text", delta, id),
    reasoning: (delta, id) => prose("reasoning", delta, id),
    /** Ends one explicit-id part; auto parts end when the kind switches. */
    endText: (id, type = "text") => {
      closePart(type, id);
    },
    /** Ends every open part. */
    closeText,
    /** Whether a part has already been written and ended. */
    hasEndedText: (id, type = "text") => closedParts.has(partKey(type, id)),

    toolStart,
    toolOutput,
    toolError,
    imageOutput,
    finishImages,
    hasStartedTool: (toolCallId) => startedTools.has(toolCallId),

    /**
     * Shows the tool (if not shown yet), asks the user, and resolves with
     * their answer. `input` is what the user sees; `request` is what the
     * approval endpoint records (defaults to the input and tool name).
     */
    approval: async ({
      input = {},
      kind,
      request,
      signal,
      title,
      toolCallId,
      toolName,
    }) => {
      toolStart({ input, kind, title, toolCallId, toolName });
      const approvalId = formatApprovalId(provider, toolCallId);
      write({ approvalId, toolCallId, type: "tool-approval-request" });
      return waitForToolApproval({
        chatId,
        runId,
        id: approvalId,
        provider,
        request: request ?? { input, toolName },
        signal: signal ?? abortSignal,
        tool: { input, title, toolName },
      });
    },

    /** Writes a plan update when the payload carries a list. */
    todos: (payload) => {
      const todos = getArrayFromPayload(payload);
      if (!todos) {
        return false;
      }
      write({
        data: {
          explanation: isRecord(payload) ? (payload.explanation ?? null) : null,
          todos,
        },
        id: "todos",
        type: "data-todos",
      });
      return true;
    },

    /** A plan update carried by a todo-style tool call, if `item` is one. */
    todosFromTool(item) {
      if (!isTodoToolName(item?.name ?? item?.tool ?? item?.type)) {
        return false;
      }
      return (
        this.todos(item?.arguments) ||
        this.todos(item?.input) ||
        this.todos(item)
      );
    },

    compaction: (id, state) => {
      if (typeof id !== "string" || !id.trim()) {
        return false;
      }
      write({ data: { state }, id, type: "data-context-compaction" });
      return true;
    },

    /**
     * Records the provider's session id; writes it unless told not to.
     * The first call that says whether the adapter `resumed` the session it
     * was given (with the `reason` when it could not) reports how the turn
     * started; the host's observer answers what the message records about
     * it. Every adapter reports this once, when it knows.
     */
    session: (id, { emit = true, resumed, reason } = {}) => {
      const nextId = typeof id === "string" && id.trim() ? id.trim() : null;
      let changed = false;
      if (typeof resumed === "boolean" && !sessionStart) {
        sessionStart =
          onSessionStart?.({ resumed, ...(reason ? { reason } : {}) }) ?? {};
        changed = Object.keys(sessionStart).length > 0;
      }
      if (nextId && nextId !== sessionId) {
        sessionId = nextId;
        changed = true;
        onSessionId?.(nextId);
      }
      if (changed && emit) {
        metadata();
      }
    },
    buildMetadata,
    metadata,
    usage: (usage, contextWindow) => {
      const formatted = formatTurnUsage(usage);
      if (!formatted) {
        return;
      }
      metadata({
        ...(toFiniteNumber(contextWindow) ? { contextWindow } : {}),
        usage: formatted,
      });
    },

    merge: (stream) => writer.merge(stream.pipeThrough(stampToolKinds())),
  };
};

/**
 * Who is told about a turn's messages while it runs, whether or not any
 * client is reading it: the host, which saves the transcript as the turn
 * runs and at the end. Set around a provider's `stream` call
 * (turn-execution.js); `streamAgentTurn` reads it, so no provider adapter
 * has to know.
 * It is told the assistant message being written (continuing the last one
 * when the turn does), at most once per `saveIntervalMs` while it changes
 * and once at the end (turn-message.js), and sees each chunk first.
 * Its `chatId` names the chat (a turn waiting on an approval is announced
 * under it, api/tool-approvals.js); its `onSessionStart` hears how the turn
 * started (`turn.session`) and answers the metadata that records it, and its
 * `onSessionId` hears each Provider session id the turn reports. `images`
 * saves the images the turn creates (image-collector.js), in a collection.
 * @type {AsyncLocalStorage<{
 *   chatId?: string,
 *   onSessionStart?: (start: { resumed: boolean, reason?: string }) => Record<string, unknown>,
 *   onSessionId?: (sessionId: string) => void,
 *   images?: Awaited<ReturnType<typeof import("./image-collector.js").createImageCollector>> | null,
 *   saveIntervalMs?: number,
 *   onChunk?: (chunk: unknown) => Promise<unknown> | unknown,
 *   onMessage: (message: unknown, options: { final: boolean }) => Promise<unknown> | unknown,
 *   onFailure?: (error: unknown) => void,
 *   onEnd?: () => void,
 * }>}
 */
export const turnObservers = new AsyncLocalStorage();

/** How often a turn's observer hears about its message by default. */
export const TURN_MESSAGE_INTERVAL_MS = 1000;

/** Follows a copy of the turn's UI-message stream for its observer. */
const observeTurn = async (stream, originalMessages, observer) => {
  const seen = observer.onChunk
    ? stream.pipeThrough(
        new TransformStream({
          async transform(chunk, controller) {
            await observer.onChunk(chunk);
            controller.enqueue(chunk);
          },
        }),
      )
    : stream;
  try {
    await followTurnMessage(seen, {
      intervalMs: observer.saveIntervalMs ?? TURN_MESSAGE_INTERVAL_MS,
      originalMessages,
      report: async (message, options) => {
        try {
          await observer.onMessage(message, options);
        } catch (error) {
          observer.onFailure?.(error);
          console.warn("[turn] Saving the turn's messages failed.", error);
        }
      },
    });
  } catch (error) {
    observer.onFailure?.(error);
    console.warn("[turn] Following the turn's messages failed.", error);
  } finally {
    observer.onEnd?.();
  }
};

/**
 * Runs `execute(turn, life, attachments)` inside a UI-message stream and
 * returns the HTTP response. `life` is the turn's lifetime
 * (turn-lifetime.js): the turn ends when the adapter ends it, or when the
 * promise `execute` returns settles. `attachments` are the prepared
 * attachments when `prepareAttachments` is set. The initial request
 * metadata is written before `execute` runs, open parts are closed after
 * the turn ends, an error after the turn was aborted is dropped, and any
 * other error reaches the client formatted.
 */
export const streamAgentTurn = ({
  execute,
  messages,
  prepareAttachments = false,
  ...turnOptions
}) => {
  const { label = turnOptions.provider, provider } = turnOptions;
  // The host's observer of this turn, which knows the chat it belongs to.
  const observer = turnObservers.getStore();
  const written = createUIMessageStream({
    originalMessages: messages,
    onError: (error) => {
      console.error(`[${provider} stream error]`, error);
      return formatStreamError(error) || `${label} request failed.`;
    },
    execute: async ({ writer }) => {
      const turn = createAgentTurn({
        writer,
        chatId: observer?.chatId ?? null,
        runId: observer?.runId ?? null,
        onSessionStart: observer?.onSessionStart,
        onSessionId: observer?.onSessionId,
        images: observer?.images ?? null,
        ...turnOptions,
      });
      // Establish the response identity before metadata can create a temporary
      // message on a client following the turn through resumeStream().
      writer.write({ type: "start" });
      turn.metadata();
      // One lifetime per turn (turn-lifetime.js): the adapter ends it once,
      // and its cleanups run however the turn ends.
      const run = (attachments) => {
        const life = createTurnLifetime(turnOptions.abortSignal);
        return life.run(() => execute(turn, life, attachments));
      };
      try {
        if (prepareAttachments) {
          await withTemporaryChatAttachments(
            { messages, signal: turnOptions.abortSignal },
            run,
          );
        } else {
          await run();
        }
      } catch (error) {
        if (!turn.aborted) {
          throw error;
        }
      } finally {
        await turn.finishImages();
        turn.closeText();
      }
    },
  });
  // Every provider's output passes the same stage (turn-output.js), so no
  // adapter chooses how often the client hears from it.
  const stream = written
    .pipeThrough(createDeltaJoiner())
    .pipeThrough(createTurnStopBoundary(turnOptions.abortSignal));

  if (!observer) {
    return createUIMessageStreamResponse({ stream });
  }
  const [toClient, toObserver] = stream.tee();
  void observeTurn(toObserver, messages, observer);
  return createUIMessageStreamResponse({ stream: toClient });
};
