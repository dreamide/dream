// Pending tool approvals: a turn asks the user through the agent-turn writer
// and waits here; the client answers through the route below.
//
// Which chats have one waiting is announced (`onToolApprovalsChange`): the
// host publishes it on its catalog channel and lists it with the catalog,
// so every client shows a chat waiting for its user, open or not.

import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { toolApprovalResponseSchema } from "@dream/protocol/schemas/tool-approvals.js";
import { handleJsonRoute } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

const pendingToolApprovals = new Map();
/** @type {Set<(event: { chatId: string, awaiting: boolean }) => void>} */
const approvalListeners = new Set();
/** @type {Set<(event: { id: string }) => void>} */
const settledListeners = new Set();

/**
 * Tells `listener` of each approval settled (answered, cancelled or
 * abandoned), by id. Returns the unsubscribe.
 * @param {(event: { id: string }) => void} listener
 */
export const onToolApprovalSettled = (listener) => {
  settledListeners.add(listener);
  return () => settledListeners.delete(listener);
};

/** Whether approval `id` still waits for an answer. */
export const isToolApprovalPending = (id) => pendingToolApprovals.has(id);

const emitSettled = (event) => {
  for (const listener of settledListeners) {
    try {
      listener(event);
    } catch (error) {
      console.warn("[approvals] A listener failed.", error);
    }
  }
};

/** The chats with an approval waiting now. */
export const awaitingApprovalChatIds = () => [
  ...new Set(
    [...pendingToolApprovals.values()]
      .map((approval) => approval.chatId)
      .filter((chatId) => typeof chatId === "string"),
  ),
];

/**
 * Tells `listener` whenever a chat starts or stops waiting on an approval
 * (its first one asked, its last one settled). Returns the unsubscribe.
 * @param {(event: { chatId: string, awaiting: boolean }) => void} listener
 */
export const onToolApprovalsChange = (listener) => {
  approvalListeners.add(listener);
  return () => approvalListeners.delete(listener);
};

const isAwaiting = (chatId) =>
  [...pendingToolApprovals.values()].some(
    (approval) => approval.chatId === chatId,
  );

const announce = (chatId, awaiting) => {
  if (typeof chatId !== "string") return;
  for (const listener of approvalListeners) {
    try {
      listener({ awaiting, chatId });
    } catch (error) {
      console.warn("[approvals] A listener failed.", error);
    }
  }
};

const registerPendingToolApproval = ({
  id,
  chatId,
  runId,
  provider,
  request,
  tool,
  respond,
}) => {
  const first = typeof chatId === "string" && !isAwaiting(chatId);
  pendingToolApprovals.set(id, {
    chatId,
    runId,
    provider,
    request,
    respond,
    tool,
  });
  if (first) announce(chatId, true);
};

/**
 * @typedef {{
 *   id: string,
 *   chatId: string | null,
 *   provider: string,
 *   toolName: string | null,
 *   title: string | null,
 *   input: unknown,
 * }} PendingToolApproval
 */

/**
 * The approvals waiting now, oldest first, with the tool each asks for and
 * its input as its user is shown them. A run sees only its own requests.
 * The chat view also includes turns started outside the queue.
 * @param {{ chatIds?: Iterable<string>, runId?: string }} [options]
 * @returns {PendingToolApproval[]}
 */
export const listToolApprovals = ({ chatIds, runId } = {}) => {
  const only = chatIds ? new Set(chatIds) : null;
  return [...pendingToolApprovals]
    .filter(
      ([, approval]) =>
        (!only || only.has(approval.chatId)) &&
        (runId === undefined || runId === approval.runId),
    )
    .map(([id, approval]) => {
      const request =
        approval.request && typeof approval.request === "object"
          ? approval.request
          : {};
      const tool = approval.tool ?? {};
      return {
        chatId: typeof approval.chatId === "string" ? approval.chatId : null,
        id,
        input: tool.input ?? request.input ?? null,
        provider: approval.provider,
        title: typeof tool.title === "string" ? tool.title : null,
        toolName:
          typeof tool.toolName === "string"
            ? tool.toolName
            : typeof request.toolName === "string"
              ? request.toolName
              : null,
      };
    });
};

/** Settles approval `id`; announces its chat when nothing else waits there. */
const removePendingToolApproval = (id) => {
  const approval = pendingToolApprovals.get(id);
  if (!approval) return;
  pendingToolApprovals.delete(id);
  emitSettled({ id });
  if (typeof approval.chatId === "string" && !isAwaiting(approval.chatId)) {
    announce(approval.chatId, false);
  }
};

/**
 * Waits for the user's answer to approval `id`. `chatId`, when the turn
 * knows it, is the chat announced as waiting meanwhile. `tool`: the tool
 * and input its user is shown, for whoever lists the approval.
 * @param {{
 *   id: string,
 *   chatId?: string | null,
 *   runId?: string | null,
 *   provider: string,
 *   request: unknown,
 *   tool?: { toolName?: string, title?: string, input?: unknown },
 *   signal?: AbortSignal,
 * }} options
 */
export const waitForToolApproval = ({
  id,
  chatId = null,
  runId = null,
  provider,
  request,
  tool,
  signal,
}) =>
  new Promise((resolve) => {
    let settled = false;

    const finish = (response) => {
      if (settled) {
        return;
      }

      settled = true;
      signal?.removeEventListener("abort", handleAbort);
      removePendingToolApproval(id);
      resolve(response);
    };

    const handleAbort = () => {
      finish({
        approved: false,
        id,
        reason: "Permission request was cancelled.",
        scope: "once",
      });
    };

    registerPendingToolApproval({
      chatId,
      runId,
      id,
      provider,
      request,
      respond: finish,
      tool,
    });

    if (signal?.aborted) {
      handleAbort();
      return;
    }

    signal?.addEventListener("abort", handleAbort, { once: true });
  });

/**
 * Settles approval `id`, if it still waits, as denied with `reason`: for a
 * turn that ended or gave up waiting, so nothing waits on it any more.
 * @param {string} id
 * @param {string} reason
 */
export const cancelToolApproval = (id, reason) => {
  const approval = pendingToolApprovals.get(id);
  if (!approval) return;
  removePendingToolApproval(id);
  void Promise.resolve(
    approval.respond({ approved: false, id, reason, scope: "once" }),
  ).catch((error) => console.warn("[approvals] Unable to cancel.", error));
};

/**
 * Answers a pending approval. Returns what the route reports: whether an
 * approval with that id was waiting, and which provider owned it.
 */
export const resolveToolApproval = async (payload) => {
  const pendingApproval = pendingToolApprovals.get(payload.id);
  if (!pendingApproval) {
    // A saved approval can outlive its provider callback after a restart.
    // Never tell the renderer that an expired callback was accepted.
    return { handled: false, status: "not-found" };
  }

  removePendingToolApproval(payload.id);
  await pendingApproval.respond(payload);
  return { handled: true, provider: pendingApproval.provider, status: "ok" };
};

export const registerToolApprovalRoutes = (app) => {
  registerRoute(app, HOST_ROUTES.toolApprovalResponse, (c) =>
    handleJsonRoute(c, toolApprovalResponseSchema, resolveToolApproval, {
      errorMessage: "Failed to resolve approval.",
      errorStatus: 500,
    }),
  );
};
