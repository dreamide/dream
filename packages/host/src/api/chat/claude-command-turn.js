// A Claude Agent command turn. The AI SDK provider labels every user message
// (`Human: …`), so Claude Code would read `/goal` as prose; a command turn
// instead sends the bare `/name args` on the Agent SDK's own query, with the
// same options an ordinary turn gets, and translates the SDK's messages into
// the turn itself. Claude Code runs the command: a local one answers with a
// synthetic assistant message and no model call; `/goal` keeps the model
// working through its Stop hook inside the one query.

import { query } from "@anthropic-ai/claude-agent-sdk";

const isRecord = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const toolResultOutput = (content) => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content ?? null;
  const texts = content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text);
  return texts.length === content.length ? texts.join("\n") : content;
};

const toTurnUsage = (usage) =>
  isRecord(usage)
    ? {
        cacheReadTokens: usage.cache_read_input_tokens ?? 0,
        inputTokens:
          (usage.input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0),
        outputTokens: usage.output_tokens ?? 0,
      }
    : null;

const resultError = (message) => {
  const errors = Array.isArray(message.errors)
    ? message.errors.filter((error) => typeof error === "string")
    : [];
  return new Error(
    errors.join("\n") ||
      (typeof message.result === "string" && message.result) ||
      `Claude Code ended the command with ${message.subtype}.`,
  );
};

/**
 * Writes one SDK message into the turn. Returns the `result` message when
 * this is the query's end, else null. Messages of a subagent (a
 * `parent_tool_use_id`) are its own and stay out of the main message.
 */
export const translateClaudeSdkMessage = (turn, message) => {
  if (!isRecord(message)) return null;
  if (typeof message.session_id === "string" && message.session_id) {
    turn.session(message.session_id, { emit: false });
  }
  if (message.type === "result") return message;
  if (message.parent_tool_use_id) return null;

  if (message.type === "assistant") {
    const content = message.message?.content;
    if (!Array.isArray(content)) return null;
    if (message.uuid && message.message?.model !== "<synthetic>") {
      turn.metadata({ nativeMessageId: message.uuid });
    }
    content.forEach((block, index) => {
      const id = `${message.message?.id ?? message.uuid}-${index}`;
      if (block?.type === "text" && block.text) {
        turn.text(block.text, id);
        turn.endText(id, "text");
      } else if (block?.type === "thinking" && block.thinking) {
        turn.reasoning(block.thinking, id);
        turn.endText(id, "reasoning");
      } else if (block?.type === "tool_use" && block.id) {
        turn.toolStart({
          input: block.input ?? {},
          toolCallId: block.id,
          toolName: block.name,
        });
      }
    });
    return null;
  }

  if (message.type === "user") {
    // Tool results, plus text Claude Code adds itself (Stop hook feedback
    // while a goal runs), which is not the user's and is not shown.
    const content = message.message?.content;
    if (!Array.isArray(content)) return null;
    for (const block of content) {
      if (block?.type !== "tool_result" || !block.tool_use_id) continue;
      const output = toolResultOutput(block.content);
      if (block.is_error) {
        turn.toolError(
          block.tool_use_id,
          typeof output === "string" ? output : JSON.stringify(output),
        );
      } else {
        turn.toolOutput(block.tool_use_id, output);
      }
    }
  }
  return null;
};

/**
 * Runs `/name args` in the Claude session `options.resume` (none for a new
 * chat) until the query's result, then ends the turn.
 *
 * @param {{
 *   turn: ReturnType<typeof import("./agent-turn.js").createAgentTurn>,
 *   life: ReturnType<typeof import("./turn-lifetime.js").createTurnLifetime>,
 *   prompt: string,
 *   options: Record<string, unknown>,
 *   runQuery?: typeof query,
 * }} params
 */
export const runClaudeCommandTurn = async ({
  life,
  options,
  prompt,
  runQuery = query,
  turn,
}) => {
  const abortController = new AbortController();
  // Stop ends the query, and with it any goal it was working toward.
  life.onAbort(() => {
    abortController.abort();
    life.done();
  });
  let finish;
  const finished = new Promise((resolve) => {
    finish = resolve;
  });
  life.defer(() => finish());

  // Streaming input, which `canUseTool` requires; it stays open until the
  // result so Claude Code does not end the session before the command does.
  async function* input() {
    yield {
      message: { content: [{ text: prompt, type: "text" }], role: "user" },
      parent_tool_use_id: null,
      session_id: "",
      type: "user",
    };
    await finished;
  }

  const messages = runQuery({
    options: { ...options, abortController },
    prompt: input(),
  });
  try {
    for await (const message of messages) {
      if (life.ended) break;
      const result = translateClaudeSdkMessage(turn, message);
      if (!result) continue;
      turn.usage(toTurnUsage(result.usage));
      if (result.subtype === "success" && !result.is_error) life.done();
      else life.fail(resultError(result));
      break;
    }
    if (!life.ended) life.done();
  } catch (error) {
    life.fail(error);
  } finally {
    finish();
  }
};
