// The Turn prompt: what an Agent turn sends its provider, given how the turn
// started. The adapter's native probe says whether the saved Provider session
// was resumed (provider-session.js decides what to ask for; the adapter
// reports what happened). From that, this module decides for every adapter:
//
// - resumed: the latest user message, the project references, the handoff
//   (what the provider missed) and the current turn's attachments;
// - not resumed: the history reconstructed as a transcript, without the
//   handoff (the transcript already holds those messages), bounded to the
//   reconstructed-prompt limits.
//
// Text-prompt adapters (Codex, OpenCode, ACP, Antigravity) send
// `buildTurnPrompt`'s text, with the skill's slash prefix when one is
// dispatched. Claude sends structured messages, so it takes
// `decideTurnContent` and encodes the messages and attachments natively.
// Adapters keep their native probe, their native session handling and their
// report of how the turn started (`turn.session`).
import { describeAttachment } from "./attachment-content.js";

/**
 * The bound on a reconstructed prompt, in characters: the whole prompt, each
 * non-user message, and each tool input or output in the transcript. The
 * oldest messages are dropped first.
 */
export const RECONSTRUCTED_PROMPT_BOUND = Object.freeze({
  maxChars: 700_000,
  maxMessageChars: 200_000,
  maxToolValueChars: 12_000,
});

// Conservative char budget per context-window token for code/JSON transcripts
// (~50-67% of the window), leaving headroom for provider system prompts, tool
// definitions, and reply/thinking tokens.
const RECONSTRUCTED_CHARS_PER_CONTEXT_TOKEN = 2;

/**
 * Tightens `baseBound` so a reconstructed prompt also fits within a model's
 * `contextWindow` (in tokens) when known. Returns `baseBound` unchanged when
 * `contextWindow` is missing or invalid.
 *
 * @param {number | null | undefined} contextWindow
 * @param {{ maxBytes?: number, maxChars?: number, maxMessageChars?: number,
 *   maxToolValueChars?: number }} [baseBound]
 */
export const boundForContextWindow = (
  contextWindow,
  baseBound = RECONSTRUCTED_PROMPT_BOUND,
) => {
  if (
    typeof contextWindow !== "number" ||
    !Number.isFinite(contextWindow) ||
    contextWindow <= 0
  ) {
    return baseBound;
  }

  const windowChars = Math.max(
    1,
    Math.floor(contextWindow * RECONSTRUCTED_CHARS_PER_CONTEXT_TOKEN),
  );
  const baseMaxChars = getCharLimit(baseBound?.maxChars);
  const baseMaxBytes = getCharLimit(baseBound?.maxBytes);
  const maxChars =
    baseMaxChars !== null ? Math.min(baseMaxChars, windowChars) : windowChars;
  const maxBytes =
    baseMaxBytes !== null ? Math.min(baseMaxBytes, windowChars) : undefined;
  const effectiveMax =
    maxBytes !== undefined ? Math.min(maxChars, maxBytes) : maxChars;
  const baseMaxMessage = getCharLimit(baseBound?.maxMessageChars);
  const maxMessageChars =
    baseMaxMessage !== null
      ? Math.min(baseMaxMessage, Math.max(20_000, Math.floor(effectiveMax / 2)))
      : undefined;
  const baseMaxTool = getCharLimit(baseBound?.maxToolValueChars);
  const maxToolValueChars =
    baseMaxTool !== null
      ? Math.min(
          baseMaxTool,
          maxMessageChars !== undefined
            ? Math.max(2_000, Math.floor(maxMessageChars / 4))
            : baseMaxTool,
        )
      : undefined;

  return {
    ...(maxBytes !== undefined ? { maxBytes } : {}),
    maxChars,
    ...(maxMessageChars !== undefined ? { maxMessageChars } : {}),
    ...(maxToolValueChars !== undefined ? { maxToolValueChars } : {}),
  };
};

const requirePromptSpace = (bound, text) => {
  if (
    (bound.maxChars != null && text.length > bound.maxChars) ||
    (bound.maxBytes != null && utf8ByteLength(text) > bound.maxBytes)
  ) {
    throw new Error(
      "The chat prompt and latest message exceed the model’s input limit. Shorten the message or start a chat with a shorter prompt.",
    );
  }
};

const reserveBoundPrefix = (bound, prefix) => {
  if (!bound || !prefix) return bound;
  const charLimit = getCharLimit(bound.maxChars);
  const byteLimit = getCharLimit(bound.maxBytes);
  if (charLimit === null && byteLimit === null) return bound;
  return {
    ...bound,
    ...(charLimit !== null
      ? { maxChars: Math.max(0, charLimit - prefix.length) }
      : {}),
    ...(byteLimit !== null
      ? { maxBytes: Math.max(0, byteLimit - utf8ByteLength(prefix)) }
      : {}),
  };
};

const TEXT_INPUT_CHUNK_CHAR_LIMIT = 900_000;

const getCharLimit = (value) =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : null;

const utf8ByteLength = (value) => Buffer.byteLength(value, "utf8");

const codePointUtf8Bytes = (cp) =>
  cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;

/** Largest prefix of `value` whose UTF-8 encoding fits in `maxBytes`. */
const sliceHeadByUtf8Bytes = (value, maxBytes) => {
  if (maxBytes <= 0 || !value) return "";
  if (utf8ByteLength(value) <= maxBytes) return value;
  let bytes = 0;
  let end = 0;
  while (end < value.length) {
    const cp = value.codePointAt(end);
    const charBytes = codePointUtf8Bytes(cp);
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    end += cp > 0xffff ? 2 : 1;
  }
  return value.slice(0, end);
};

/** Largest suffix of `value` whose UTF-8 encoding fits in `maxBytes`. */
const sliceTailByUtf8Bytes = (value, maxBytes) => {
  if (maxBytes <= 0 || !value) return "";
  if (utf8ByteLength(value) <= maxBytes) return value;
  let bytes = 0;
  let start = value.length;
  while (start > 0) {
    let charStart = start - 1;
    const code = value.charCodeAt(charStart);
    if (code >= 0xdc00 && code <= 0xdfff && charStart > 0) {
      const prev = value.charCodeAt(charStart - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) {
        charStart -= 1;
      }
    }
    const cp = value.codePointAt(charStart);
    const charBytes = codePointUtf8Bytes(cp);
    if (bytes + charBytes > maxBytes) break;
    bytes += charBytes;
    start = charStart;
  }
  return value.slice(start);
};

const CHARS_METRIC = {
  measure: (value) => value.length,
  sliceHead: (value, max) => (max <= 0 ? "" : value.slice(0, max)),
  sliceTail: (value, max) => (max <= 0 ? "" : value.slice(-max)),
};

const UTF8_BYTES_METRIC = {
  measure: utf8ByteLength,
  sliceHead: sliceHeadByUtf8Bytes,
  sliceTail: sliceTailByUtf8Bytes,
};

const stringifyValue = (value) => {
  if (typeof value === "string") {
    return value;
  }

  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
};

const truncateText = (
  value,
  maxUnits,
  label,
  limitLabel,
  metric = CHARS_METRIC,
) => {
  const limit = getCharLimit(maxUnits);
  if (limit === null || metric.measure(value) <= limit) {
    return value;
  }

  const marker = `\n...[${label} truncated to fit ${limitLabel} input limits]...\n`;
  const markerSize = metric.measure(marker);
  if (limit <= markerSize) {
    return metric.sliceHead(value, limit);
  }

  const availableUnits = limit - markerSize;
  const headUnits = Math.ceil(availableUnits * 0.65);
  const tailUnits = availableUnits - headUnits;
  return `${metric.sliceHead(value, headUnits)}${marker}${metric.sliceTail(value, tailUnits)}`;
};

const truncationNotice = (label) =>
  `[Conversation transcript truncated to fit ${label} input limits.]`;

const buildBoundedTranscript = (
  serializedMessages,
  maxUnits,
  limitLabel,
  metric = CHARS_METRIC,
) => {
  const limit = getCharLimit(maxUnits);
  const transcript = serializedMessages.join("\n\n");
  if (limit === null || metric.measure(transcript) <= limit) {
    return transcript;
  }

  const notice = truncationNotice(limitLabel);
  const noticeSize = metric.measure(notice);
  if (limit <= noticeSize) {
    return metric.sliceHead(notice, limit);
  }

  let remainingUnits = limit - noticeSize - 2;
  const selectedMessages = [];

  for (let index = serializedMessages.length - 1; index >= 0; index -= 1) {
    const serialized = serializedMessages[index];
    const separatorUnits = selectedMessages.length > 0 ? 2 : 0;
    const availableUnits = remainingUnits - separatorUnits;
    if (availableUnits <= 0) {
      break;
    }

    const messageSize = metric.measure(serialized);
    if (messageSize <= availableUnits) {
      selectedMessages.unshift(serialized);
      remainingUnits -= messageSize + separatorUnits;
      continue;
    }

    selectedMessages.unshift(
      truncateText(serialized, availableUnits, "message", limitLabel, metric),
    );
    break;
  }

  return [notice, ...selectedMessages].join("\n\n");
};

export const getLatestUserMessage = (messages) => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === "user") {
      return message;
    }
  }

  return null;
};

/** Splits a long text into parts a provider accepts one at a time. */
export const chunkTextInput = (
  text,
  chunkSize = TEXT_INPUT_CHUNK_CHAR_LIMIT,
) => {
  if (typeof text !== "string" || text.length <= chunkSize) {
    return [text ?? ""];
  }

  const chunks = [];
  for (let index = 0; index < text.length; index += chunkSize) {
    chunks.push(text.slice(index, index + chunkSize));
  }
  return chunks;
};

/**
 * One message as prompt text: its text, its attachments described by the
 * shared attachment rules, and its tool calls. Labelled with its role
 * (`USER:`) unless `labelled` is false.
 *
 * @param {any} message
 * @param {{ labelled?: boolean, limitLabel?: string, maxMessageChars?: number,
 *   maxToolValueChars?: number }} [options]
 */
export const serializeTurnMessage = (message, options) => {
  if (!message || typeof message !== "object") {
    return "";
  }

  const {
    labelled = true,
    limitLabel = "provider",
    maxMessageChars: messageLimit,
    maxToolValueChars: toolValueLimit,
  } = options && typeof options === "object" ? options : {};
  const maxMessageChars = getCharLimit(messageLimit);
  const maxToolValueChars = getCharLimit(toolValueLimit);
  const role =
    typeof message.role === "string" && message.role.trim()
      ? message.role.trim()
      : "unknown";
  const parts = Array.isArray(message.parts) ? message.parts : [];
  const sections = [];

  for (const part of parts) {
    if (!part || typeof part !== "object") {
      continue;
    }

    if (part.type === "text" && typeof part.text === "string") {
      const text = part.text.trim();
      if (text) {
        sections.push(text);
      }
      continue;
    }

    if (part.type === "file") {
      sections.push(describeAttachment(part));
      continue;
    }

    if (
      typeof part.type === "string" &&
      (part.type.startsWith("tool-") || part.type === "dynamic-tool")
    ) {
      const toolName =
        part.type === "dynamic-tool"
          ? typeof part.toolName === "string" && part.toolName.trim()
            ? part.toolName.trim()
            : "tool"
          : part.type.slice(5);
      const formatToolValue = (value, label) =>
        truncateText(
          stringifyValue(value),
          maxToolValueChars,
          `${toolName} ${label}`,
          limitLabel,
        );
      const toolSummary = [
        `[Tool ${toolName}]`,
        part.input !== undefined
          ? `input:\n${formatToolValue(part.input, "input")}`
          : null,
        part.output !== undefined
          ? `output:\n${formatToolValue(part.output, "output")}`
          : null,
        typeof part.errorText === "string" && part.errorText.trim()
          ? `error:\n${formatToolValue(part.errorText.trim(), "error")}`
          : null,
      ]
        .filter(Boolean)
        .join("\n");

      if (toolSummary) {
        sections.push(toolSummary);
      }
    }
  }

  if (sections.length === 0) {
    return "";
  }

  const body = sections.join("\n\n");
  return truncateText(
    labelled ? `${role.toUpperCase()}:\n${body}` : body,
    role.toLowerCase() === "user" ? null : maxMessageChars,
    `${role} message`,
    limitLabel,
  );
};

/** The project references with the handoff after them, or null. */
export const withSessionHandoff = (projectReferencesPrompt, sessionHandoff) =>
  [projectReferencesPrompt, sessionHandoff].filter(Boolean).join("\n\n") ||
  null;

/** A `$skill` dispatched as the agent's own `/name`, which it reads first. */
export const applySkillSlashPrefix = (prompt, slashCommand) => {
  if (!slashCommand) {
    return prompt;
  }
  return `/${slashCommand} ${prompt}`;
};

/**
 * The history reconstructed as one prompt: framing, the transcript, the
 * references and the current turn's attachments. With a `bound`, the oldest
 * messages give way first so the whole prompt fits.
 *
 * @param {{
 *   bound?: { maxBytes?: number, maxChars?: number, maxMessageChars?: number,
 *     maxToolValueChars?: number } | null,
 *   currentTurnAttachments?: string | null,
 *   currentTurnProjectReferences?: string | null,
 *   preserveLatest?: boolean,
 *   limitLabel?: string,
 *   messages: any[],
 *   projectPath: string,
 *   runtimeDescription: string,
 *   systemPrompt?: string | null,
 * }} options
 */
export const buildReconstructedPrompt = ({
  bound = null,
  currentTurnAttachments,
  currentTurnProjectReferences,
  preserveLatest = false,
  limitLabel = "provider",
  messages,
  projectPath,
  runtimeDescription,
  systemPrompt,
}) => {
  const { maxBytes, maxChars, maxMessageChars, maxToolValueChars } =
    bound ?? {};
  const serializedMessages = messages
    .map((message) =>
      serializeTurnMessage(message, {
        limitLabel,
        maxMessageChars,
        maxToolValueChars,
      }),
    )
    .filter(Boolean);
  const composePrompt = (transcript) =>
    [
      systemPrompt,
      `Active project: ${projectPath}`,
      runtimeDescription,
      transcript ? `Conversation transcript:\n\n${transcript}` : null,
      currentTurnProjectReferences,
      currentTurnAttachments,
      "Continue the conversation naturally and complete the user's latest request.",
    ]
      .filter(Boolean)
      .join("\n\n");
  const charLimit = getCharLimit(maxChars);
  const byteLimit = getCharLimit(maxBytes);
  if (preserveLatest && bound) {
    // Reserve the actual framing, latest request and standing instructions,
    // including the notice when earlier messages have to be dropped.
    const latest = serializedMessages.at(-1) ?? "";
    const minimum =
      serializedMessages.length > 1
        ? [truncationNotice(limitLabel), latest].join("\n\n")
        : latest;
    requirePromptSpace(bound, composePrompt(minimum));
  }
  const promptWithoutTranscript = composePrompt(null);
  const transcriptPrefix = "Conversation transcript:\n\n";

  const fitToLimit = (limit, metric) => {
    if (serializedMessages.length === 0) {
      return truncateText(
        composePrompt(""),
        limit,
        "prompt",
        limitLabel,
        metric,
      );
    }
    const transcriptBudget = Math.max(
      0,
      limit -
        metric.measure(promptWithoutTranscript) -
        metric.measure(transcriptPrefix) -
        2,
    );
    const transcript = buildBoundedTranscript(
      serializedMessages,
      transcriptBudget,
      limitLabel,
      metric,
    );
    return truncateText(
      composePrompt(transcript),
      limit,
      "prompt",
      limitLabel,
      metric,
    );
  };

  let prompt =
    charLimit !== null
      ? fitToLimit(charLimit, CHARS_METRIC)
      : composePrompt(serializedMessages.join("\n\n"));

  if (byteLimit !== null && utf8ByteLength(prompt) > byteLimit) {
    prompt = fitToLimit(byteLimit, UTF8_BYTES_METRIC);
    if (charLimit !== null && prompt.length > charLimit) {
      prompt = truncateText(
        prompt,
        charLimit,
        "prompt",
        limitLabel,
        CHARS_METRIC,
      );
    }
  }

  return prompt;
};

/**
 * The latest user message with the context and attachments after it.
 * `labelled: false` sends the user's own words without the `USER:` label.
 */
export const buildLatestUserPrompt = (
  messages,
  currentTurnAttachments = null,
  context = null,
  { labelled = true } = {},
) => {
  const latestUserMessage = getLatestUserMessage(messages);
  const serialized = latestUserMessage
    ? serializeTurnMessage(latestUserMessage, { labelled })
    : null;
  return [serialized, context, currentTurnAttachments]
    .filter(Boolean)
    .join("\n\n");
};

const measureStructuredPart = (part) => {
  if (!part || typeof part !== "object") return 0;
  if (part.type === "text" && typeof part.text === "string") {
    return part.text.length;
  }
  if (part.type === "file") {
    return describeAttachment(part).length;
  }
  if (
    typeof part.type === "string" &&
    (part.type.startsWith("tool-") || part.type === "dynamic-tool")
  ) {
    let size = 32;
    if (part.input !== undefined) size += stringifyValue(part.input).length;
    if (part.output !== undefined) size += stringifyValue(part.output).length;
    if (typeof part.errorText === "string") size += part.errorText.length;
    return size;
  }
  return 0;
};

const boundStructuredMessage = (
  message,
  { limitLabel, maxMessageChars, maxToolValueChars },
) => {
  if (
    !message ||
    typeof message !== "object" ||
    !Array.isArray(message.parts)
  ) {
    return { changed: false, message, size: 0 };
  }

  const isUser =
    typeof message.role === "string" && message.role.toLowerCase() === "user";
  let changed = false;

  let parts = message.parts.map((part) => {
    if (!part || typeof part !== "object" || isUser) return part;
    if (
      typeof part.type === "string" &&
      (part.type.startsWith("tool-") || part.type === "dynamic-tool") &&
      maxToolValueChars !== null
    ) {
      const toolName =
        part.type === "dynamic-tool"
          ? typeof part.toolName === "string" && part.toolName.trim()
            ? part.toolName.trim()
            : "tool"
          : part.type.slice(5);
      let nextPart = part;
      const ensureClone = () => {
        if (nextPart === part) {
          nextPart = { ...part };
          changed = true;
        }
      };
      if (part.input !== undefined) {
        const serialized = stringifyValue(part.input);
        if (serialized.length > maxToolValueChars) {
          ensureClone();
          const truncated = truncateText(
            serialized,
            maxToolValueChars,
            `${toolName} input`,
            limitLabel,
          );
          nextPart.input =
            part.input !== null && typeof part.input === "object"
              ? { truncated }
              : truncated;
        }
      }
      if (part.output !== undefined) {
        const serialized = stringifyValue(part.output);
        if (serialized.length > maxToolValueChars) {
          ensureClone();
          nextPart.output = truncateText(
            serialized,
            maxToolValueChars,
            `${toolName} output`,
            limitLabel,
          );
        }
      }
      if (
        typeof part.errorText === "string" &&
        part.errorText.length > maxToolValueChars
      ) {
        ensureClone();
        nextPart.errorText = truncateText(
          part.errorText,
          maxToolValueChars,
          `${toolName} error`,
          limitLabel,
        );
      }
      return nextPart;
    }
    return part;
  });

  let size = parts.reduce((sum, part) => sum + measureStructuredPart(part), 0);

  if (!isUser && maxMessageChars !== null && size > maxMessageChars) {
    let remainingTextBudget = Math.max(
      0,
      maxMessageChars -
        parts.reduce(
          (sum, part) =>
            part?.type === "text" ? sum : sum + measureStructuredPart(part),
          0,
        ),
    );
    parts = parts.map((part) => {
      if (part?.type !== "text" || typeof part.text !== "string") return part;
      if (part.text.length <= remainingTextBudget) {
        remainingTextBudget -= part.text.length;
        return part;
      }
      changed = true;
      const truncated = truncateText(
        part.text,
        remainingTextBudget,
        `${message.role || "assistant"} message`,
        limitLabel,
      );
      remainingTextBudget = 0;
      return { ...part, text: truncated };
    });
    size = parts.reduce((sum, part) => sum + measureStructuredPart(part), 0);
  }

  return {
    changed,
    message: changed ? { ...message, parts } : message,
    size,
  };
};

/**
 * Bounds a structured UI message history (for providers such as Claude Code
 * that send messages rather than a single flattened transcript) using the same
 * oldest-first and per-tool/per-message limits. Returns `messages` untouched
 * when everything already fits.
 *
 * @param {any[]} messages
 * @param {{ bound?: { maxChars?: number, maxMessageChars?: number,
 *   maxToolValueChars?: number } | null, limitLabel?: string }} [options]
 */
export const boundStructuredMessages = (messages, options) => {
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  const bound = options?.bound ?? null;
  if (!bound) return messages;

  const limitLabel = options?.limitLabel ?? "provider";
  const maxChars = getCharLimit(bound.maxChars);
  const maxMessageChars = getCharLimit(bound.maxMessageChars);
  const maxToolValueChars = getCharLimit(bound.maxToolValueChars);

  let anyChanged = false;
  let totalSize = 0;
  const bounded = messages.map((message) => {
    const entry = boundStructuredMessage(message, {
      limitLabel,
      maxMessageChars,
      maxToolValueChars,
    });
    if (entry.changed) anyChanged = true;
    totalSize += entry.size;
    return entry;
  });

  if (maxChars === null || totalSize <= maxChars) {
    return anyChanged ? bounded.map((entry) => entry.message) : messages;
  }

  const noticeText = truncationNotice(limitLabel);
  const lastEntry = bounded[bounded.length - 1];
  const selected = [lastEntry.message];
  let remaining = maxChars - noticeText.length - lastEntry.size;

  for (let index = bounded.length - 2; index >= 0; index -= 1) {
    const entry = bounded[index];
    if (entry.size > remaining) {
      break;
    }
    selected.unshift(entry.message);
    remaining -= entry.size;
  }

  if (selected.length < bounded.length) {
    selected.unshift({
      id: "dream-transcript-truncated",
      parts: [{ text: noticeText, type: "text" }],
      role: "user",
    });
  }

  return selected;
};

/**
 * The shared decision, for any form the provider takes: which messages the
 * turn carries and the context sent with them. A resumed turn carries only
 * the latest user message, with the handoff after the references; a turn
 * that did not resume carries the whole history (bounded when `bound` is
 * given) and the references alone.
 *
 * @param {{ resumed: boolean, messages: any[],
 *   bound?: { maxChars?: number, maxMessageChars?: number,
 *     maxToolValueChars?: number } | null,
 *   limitLabel?: string,
 *   chatPrompt?: string,
 *   projectReferencesPrompt?: string | null, sessionHandoff?: string | null }} options
 * @returns {{ resumed: boolean, messages: any[], context: string | null }}
 */
export const decideTurnContent = ({
  bound = null,
  limitLabel = "provider",
  messages,
  chatPrompt = "",
  projectReferencesPrompt = null,
  resumed,
  sessionHandoff = null,
}) => {
  const instructions = chatPrompt
    ? `User instructions for this chat:\n${chatPrompt}`
    : null;
  const references =
    [instructions, projectReferencesPrompt].filter(Boolean).join("\n\n") ||
    null;
  if (instructions && bound) {
    const latest = serializeTurnMessage(getLatestUserMessage(messages));
    requirePromptSpace(
      bound,
      [latest, references, resumed && sessionHandoff]
        .filter(Boolean)
        .join("\n\n"),
    );
    bound = reserveBoundPrefix(bound, references);
  }
  return resumed
    ? {
        context: withSessionHandoff(references, sessionHandoff),
        messages: [getLatestUserMessage(messages)].filter(Boolean),
        resumed: true,
      }
    : {
        context: references,
        messages: bound
          ? boundStructuredMessages(messages, { bound, limitLabel })
          : messages,
        resumed: false,
      };
};

/**
 * The text a text-prompt provider is sent for this turn.
 *
 * `form` is the provider's framing: `label` names it in a truncation notice,
 * `runtimeDescription` and `systemPrompt` frame a reconstruction, and
 * `plain` is for a provider that takes the user's own words, so the latest
 * message is sent unlabelled and a first turn (a single message) is sent as
 * that message rather than as a transcript.
 *
 * @param {{
 *   resumed: boolean,
 *   messages: any[],
 *   projectPath: string,
 *   chatPrompt?: string,
 *   projectReferencesPrompt?: string | null,
 *   sessionHandoff?: string | null,
 *   currentTurnAttachments?: string | null,
 *   skillSlashCommand?: string | null,
 *   form: { bound?: { maxBytes?: number, maxChars?: number,
 *     maxMessageChars?: number, maxToolValueChars?: number }, label: string,
 *     runtimeDescription: string, systemPrompt?: string | null,
 *     plain?: boolean },
 * }} options
 */
export const buildTurnPrompt = ({
  currentTurnAttachments = null,
  form,
  messages,
  projectPath,
  chatPrompt = "",
  projectReferencesPrompt = null,
  resumed,
  sessionHandoff = null,
  skillSlashCommand = null,
}) => {
  const { context } = decideTurnContent({
    messages,
    chatPrompt,
    projectReferencesPrompt,
    resumed,
    sessionHandoff,
  });
  const plain = form.plain === true;
  const slashPrefix = skillSlashCommand ? `/${skillSlashCommand} ` : "";
  const bound = reserveBoundPrefix(
    form.bound ?? RECONSTRUCTED_PROMPT_BOUND,
    slashPrefix,
  );
  const latestOnly = resumed || (plain && messages.length <= 1);
  const prompt = latestOnly
    ? buildLatestUserPrompt(messages, currentTurnAttachments, context, {
        labelled: !plain,
      })
    : buildReconstructedPrompt({
        bound,
        currentTurnAttachments,
        currentTurnProjectReferences: context,
        preserveLatest: Boolean(chatPrompt),
        limitLabel: form.label,
        messages,
        projectPath,
        runtimeDescription: form.runtimeDescription,
        systemPrompt: form.systemPrompt,
      });
  if (latestOnly && chatPrompt) requirePromptSpace(bound, prompt);
  return applySkillSlashPrefix(prompt, skillSlashCommand);
};
