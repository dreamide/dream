// @ts-check
// The contract between an agent turn on the server and the chat client.
//
// The server writes a turn as AI SDK UI-message chunks; two things in that
// stream are Dream's own and have to be agreed on by both sides: the
// approval id a tool-approval request carries, and the metadata stamped on
// the response message. Both live here so neither side guesses.

/** @typedef {import("./provider-capabilities.js").AiProvider} AiProvider */
/**
 * A file or folder a message points the agent at.
 * @typedef {{ kind: "file" | "folder", name: string, parentPath: string, path: string }} ProjectReference
 */
/**
 * The tokens a turn used, as the AI SDK counts them; a count the provider
 * did not report is undefined.
 * @typedef {object} LanguageModelUsage
 * @property {number | undefined} inputTokens
 * @property {{ noCacheTokens: number | undefined, cacheReadTokens: number | undefined, cacheWriteTokens: number | undefined }} inputTokenDetails
 * @property {number | undefined} outputTokens
 * @property {{ textTokens: number | undefined, reasoningTokens: number | undefined }} outputTokenDetails
 * @property {number | undefined} totalTokens
 * @property {JsonObject} [raw] The provider's
 *   own usage report.
 */
/** @typedef {import("./types/json.js").JsonObject} JsonObject */

/** @typedef {{ status: "finished" | "interrupted" } | { status: "failed", detail: string }} AgentTurnEnding */

/** A Host may omit the ending if it only reports running state.
 * @param {unknown} value
 * @returns {AgentTurnEnding | undefined}
 */
export const readAgentTurnEnding = (value) => {
  if (!value || typeof value !== "object" || !("status" in value)) return;
  const { status } = value;
  if (status === "finished" || status === "interrupted") return { status };
  if (
    status === "failed" &&
    "detail" in value &&
    typeof value.detail === "string"
  )
    return { status, detail: value.detail };
};

/**
 * The metadata a response message carries. The server stamps the request
 * fields when the turn starts, the remote session once the provider names
 * it, and usage when the turn ends; the client adds the timestamps.
 * @typedef {object} ChatMessageMetadata
 * @property {string} [checkpointId]
 * @property {string} [completedAt]
 * @property {number} [contextWindow]
 * @property {string} [createdAt]
 * @property {string} [model]
 * @property {string} [modelLabel]
 * @property {string} [modelSpeed]
 * @property {string} [modelSpeedLabel]
 * @property {AiProvider} [provider]
 * @property {string} [nativeMessageId] Inclusive Claude branch boundary.
 * @property {string} [nativeTurnId] Inclusive Codex branch boundary.
 * @property {number} [orchestrationToolsVersion] Dynamic tools registered on the native session.
 * @property {string} [orchestrationToolSet] Which ones, by name (`orchestrationToolSet`).
 * @property {{ strategy: "resumed" | "delta" | "native-fork" | "reconstructed", afterMessageId?: string, sourceMessageId?: string, reason?: string }} [contextTransfer]
 *   How the turn started on its provider's side, as the adapter reported it
 *   (packages/host/src/api/chat/provider-session.js). Absent on a chat's first turn.
 * @property {ProjectReference[]} [projectReferences]
 * @property {string} [reasoningEffort]
 * @property {string} [reasoningLabel]
 * @property {string} [remoteConversationId]
 * @property {string} [remoteConversationModel]
 * @property {string} [remoteConversationModelSpeed]
 * @property {string} [remoteConversationProjectPath]
 * @property {string} [startedAt]
 * @property {LanguageModelUsage} [usage]
 */

/**
 * The version of Dream's orchestration tools a native session was started
 * with, stamped as `orchestrationToolsVersion` by a provider whose tools are
 * fixed when its session starts. A session with another version cannot carry
 * a turn that needs them.
 */
export const ORCHESTRATION_TOOLS_VERSION = 2;

/** The delegation tools every orchestration scope has (delegation.js). */
export const DELEGATION_TOOL_NAMES = Object.freeze([
  "delegate_task",
  "orchestration_capabilities",
  "task_cancel",
  "task_status",
]);

/**
 * A tool set's identity, from its tools' names: a Bot's turn has more tools
 * than an ordinary one, and a session started with one set cannot carry a
 * turn that needs another.
 * @param {Iterable<string>} names
 */
export const orchestrationToolSet = (names) =>
  `${ORCHESTRATION_TOOLS_VERSION}:${[...names].sort().join(",")}`;

/**
 * The tool set a native session was started with, from its stamp. A session
 * stamped before sets were named (the version alone) had the delegation
 * tools only.
 * @param {{ orchestrationToolSet?: string, orchestrationToolsVersion?: number } | null | undefined} metadata
 */
export const sessionToolSet = (metadata) =>
  metadata?.orchestrationToolSet ??
  (metadata?.orchestrationToolsVersion === ORCHESTRATION_TOOLS_VERSION
    ? orchestrationToolSet(DELEGATION_TOOL_NAMES)
    : null);

const APPROVAL_ID_SEPARATOR = ":";

/**
 * The id a tool-approval request carries: the provider that owns the tool
 * call, then the tool call id. The same function on both sides is the whole
 * scheme.
 * @param {AiProvider} provider
 * @param {string} toolCallId
 * @returns {string}
 */
export const formatApprovalId = (provider, toolCallId) =>
  `${provider}${APPROVAL_ID_SEPARATOR}${toolCallId}`;

/**
 * @param {unknown} approvalId
 * @returns {{ provider: string, toolCallId: string } | null}
 */
export const parseApprovalId = (approvalId) => {
  if (typeof approvalId !== "string") {
    return null;
  }

  const separatorIndex = approvalId.indexOf(APPROVAL_ID_SEPARATOR);
  if (separatorIndex <= 0 || separatorIndex === approvalId.length - 1) {
    return null;
  }

  return {
    provider: approvalId.slice(0, separatorIndex),
    toolCallId: approvalId.slice(separatorIndex + 1),
  };
};

/**
 * Claude's approvals are resolved by the AI SDK inside the client's `Chat`;
 * every other provider waits on Dream's own approval endpoint. The client
 * answers both through the endpoint, and skips the SDK path for Claude.
 * @param {unknown} approvalId
 * @returns {boolean}
 */
export const isAiSdkApproval = (approvalId) =>
  parseApprovalId(approvalId)?.provider === "anthropic";
