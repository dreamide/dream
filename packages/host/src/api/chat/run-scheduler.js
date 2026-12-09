// The host owns dispatch; clients submit durable intent and observe streams.
//
// A Bot run (one its schedule started, `botRun` on the request) has nobody
// watching: an approval it asks for that nobody answers in time ends its
// turn, and the run fails with "Approval expired.". Ordinary chats wait.
import { randomUUID } from "node:crypto";
import {
  cancelToolApproval,
  isToolApprovalPending,
  onToolApprovalSettled,
} from "../tool-approvals.js";

/** How long a Bot run's approval waits for an answer. */
export const BOT_RUN_APPROVAL_TIMEOUT_MS = 30 * 60_000;

/** The error a Bot run fails with when its approval expires. */
export const APPROVAL_EXPIRED = "Approval expired.";

/**
 * @param {{
 *   catalog: any, turns: any, execute: Function,
 *   approvals?: {
 *     isPending: (id: string) => boolean,
 *     onSettled: (listener: (event: { id: string }) => void) => () => void,
 *     cancel: (id: string, reason: string) => void },
 *   approvalTimeoutMs?: number,
 *   timers?: { setTimeout: (callback: () => void, ms: number) => unknown,
 *     clearTimeout: (timer: unknown) => void },
 *   prepare?: (request: any) => Promise<any>,
 *   onSubmitted?: (chatId: string, request: any) => void,
 * }} options
 *   `approvals`: whether an approval still waits, each one settled, and
 *   how to cancel one.
 *   `approvalTimeoutMs`: how long a Bot run's approval may wait.
 *   `prepare`: a submitted request as it is queued, with what it leaves
 *   out filled in (api/chat/run-config.js).
 *   `onSubmitted`: told of each submission newly queued, as queued (the
 *   host titles a new chat from it: host/chat-housekeeping.js).
 */
export function createRunScheduler({
  catalog,
  turns,
  execute,
  approvals = {
    cancel: cancelToolApproval,
    isPending: isToolApprovalPending,
    onSettled: onToolApprovalSettled,
  },
  approvalTimeoutMs = BOT_RUN_APPROVAL_TIMEOUT_MS,
  prepare = async (request) => request,
  onSubmitted = () => {},
  timers = {
    clearTimeout: (timer) => clearTimeout(timer),
    setTimeout: (callback, ms) => {
      const timer = setTimeout(callback, ms);
      timer.unref?.();
      return timer;
    },
  },
}) {
  const runStore = catalog.runs;
  const botStore = catalog.bots;
  let ready;
  let closed = false;
  let delegation;
  const workers = new Map();
  // SQLite owns Pause. These guards cover only the gap between a durable
  // claim and starting its turn, and Stop's work on live descendants.
  const claiming = new Set();
  const pendingHolds = new Map();
  const initialize = () =>
    (ready ??= runStore.mutateRunQueue({ type: "recover" }));
  const change = (chatId, id, status, error) =>
    runStore.mutateRunQueue({ type: "status", chatId, id, status, error });
  // Only Stop and host shutdown abort a turn. A stopped turn is finished
  // business; one cut off by shutdown is interrupted and waits for review.
  const ended = (chatId, id) =>
    closed
      ? change(chatId, id, "interrupted")
      : change(chatId, id, "cancelled", "Stopped.");

  const drain = (chatId) => {
    if (closed || workers.has(chatId) || pendingHolds.has(chatId)) return;
    const worker = (async () => {
      await initialize();
      while (!closed && !pendingHolds.has(chatId) && !turns.isRunning(chatId)) {
        claiming.add(chatId);
        const run = await runStore.mutateRunQueue({ type: "claim", chatId });
        const mayStart = claiming.delete(chatId);
        if (!run) return;
        if (closed || !mayStart) {
          // Held while claiming: it never started, so it goes back in line.
          await change(chatId, run.id, "queued");
          return;
        }
        let status = "running";
        let scope;
        // Each approval a Bot run's turn asks for (its own
        // `tool-approval-request` chunks, never another turn's in the same
        // chat) has its own deadline; the first one missed stops the turn
        // and its delegated tasks. When the turn ends, the watch ends with
        // it, and an approval still waiting, the expired one included, is
        // settled, so nothing (a retry included) waits on it.
        const watched = Boolean(run.request?.botRun);
        let expired = false;
        let turnEnded = false;
        const deadlines = new Map();
        const stopWatching = watched
          ? approvals.onSettled(({ id }) => {
              if (!deadlines.has(id)) return;
              timers.clearTimeout(deadlines.get(id));
              deadlines.delete(id);
            })
          : () => {};
        const watchApproval = (id) => {
          if (!watched || turnEnded || deadlines.has(id)) return;
          // Answered before its chunk was read: nothing to wait for.
          if (!approvals.isPending(id)) return;
          deadlines.set(
            id,
            timers.setTimeout(() => {
              if (expired || turnEnded) return;
              expired = true;
              turns.stop(chatId);
              void stopDelegatedTasks(chatId);
            }, approvalTimeoutMs),
          );
        };
        const endWatch = () => {
          if (turnEnded) return;
          turnEnded = true;
          stopWatching();
          for (const [id, deadline] of deadlines) {
            timers.clearTimeout(deadline);
            approvals.cancel(
              id,
              expired ? APPROVAL_EXPIRED : "The turn ended.",
            );
          }
          deadlines.clear();
        };
        try {
          const ending = await turns
            .run({
              chatId,
              run: async (signal) => {
                // A turn in a Bot's project gets the Bot's tools too.
                const bot = (await botStore.getBotByChat?.(chatId)) ?? null;
                scope = delegation?.open(run, signal, { bot });
                const chat = await catalog.getChat(chatId);
                if (!chat || chat.deletedAt)
                  throw new Error("Chat no longer exists.");
                const messages = catalog.getTranscript
                  ? await catalog.getTranscript(chatId)
                  : JSON.parse(await catalog.getTranscriptJson(chatId));
                // An explicitly retried interrupted run already has its user message.
                if (
                  !messages.some(
                    (message) => message.id === run.request.message.id,
                  )
                )
                  messages.push(run.request.message);
                else if (messages.at(-1)?.id !== run.request.message.id)
                  messages.push({ ...run.request.message, id: randomUUID() });
                // Only the submission is new: the rows before it were just read.
                const submitted = messages.length - 1;
                if (
                  !(await catalog.saveTranscript(
                    chatId,
                    messages.slice(submitted),
                    { fromIndex: submitted, origin: "host" },
                  ))
                )
                  throw new Error("Unable to save submission.");
                return execute(
                  {
                    ...run.request,
                    chatId,
                    messages,
                  },
                  {
                    catalog,
                    // Saved above: the turn writes only its own message.
                    requestSaved: true,
                    signal,
                    orchestration: scope,
                    onChunk: async (chunk) => {
                      if (chunk.type === "tool-approval-request")
                        watchApproval(chunk.approvalId);
                      const next =
                        chunk.type === "tool-approval-request"
                          ? "waiting"
                          : [
                                "tool-output-available",
                                "tool-output-error",
                                "text-delta",
                              ].includes(chunk.type)
                            ? "running"
                            : status;
                      if (status !== next) {
                        status = next;
                        await change(chatId, run.id, status);
                      }
                    },
                  },
                );
              },
            })
            // Before anything else is awaited: the chat is free again, the
            // next turn's approvals are not this run's, and its tools die
            // with it.
            .finally(() => {
              endWatch();
              scope?.close();
            });
          if (expired) {
            await failExpired(chatId, run.id);
            return;
          }
          if (ending.status === "interrupted") {
            await ended(chatId, run.id);
            return;
          }
          await change(chatId, run.id, "completed");
        } catch (error) {
          if (expired) {
            await failExpired(chatId, run.id);
            return;
          }
          await change(
            chatId,
            run.id,
            "failed",
            error instanceof Error ? error.message : String(error),
          );
          return;
        } finally {
          endWatch();
          scope?.close();
        }
      }
    })()
      .catch((error) => console.warn("[queue] Dispatch failed.", error))
      .finally(async () => {
        claiming.delete(chatId);
        workers.delete(chatId);
        if (closed || pendingHolds.has(chatId) || turns.isRunning(chatId))
          return;
        // Enqueue can race the last empty claim. Recheck after releasing ownership.
        if (await runStore.hasDispatchableRun(chatId).catch(() => false))
          drain(chatId);
      });
    workers.set(chatId, worker);
  };

  // Recorded failed first: a parent that is no longer running admits no
  // delegation, so the sweep after it also finds a task whose write was
  // already on its way when the turn stopped.
  const failExpired = async (chatId, id) => {
    await change(chatId, id, "failed", APPROVAL_EXPIRED);
    await stopDelegatedTasks(chatId);
  };

  const stopDelegatedTasks = async (chatId) => {
    try {
      for (const childChatId of await runStore.delegatedChatIds(chatId)) {
        await hold(childChatId, "cancel-task");
      }
    } catch (error) {
      console.warn("[queue] Unable to stop delegated tasks.", error);
    }
  };

  // Hold dispatch until the durable change and any live descendant stops
  // finish. A fresh submission committed afterwards may resume the queue.
  const hold = async (chatId, action) => {
    claiming.delete(chatId);
    pendingHolds.set(chatId, (pendingHolds.get(chatId) ?? 0) + 1);
    try {
      await initialize();
      await runStore.mutateRunQueue({
        chatId,
        type: action === "cancel-task" ? "cancel-task" : "pause",
      });
      if (action !== "pause") {
        turns.stop(chatId);
        for (const childChatId of await runStore.delegatedChatIds(chatId)) {
          await hold(childChatId, "cancel-task");
        }
      }
    } finally {
      const remaining = pendingHolds.get(chatId) - 1;
      if (remaining) pendingHolds.set(chatId, remaining);
      else {
        pendingHolds.delete(chatId);
        drain(chatId);
      }
    }
  };

  return {
    setDelegation(service) {
      delegation = service;
    },
    dispatch: drain,
    initialize,
    async submit(request) {
      if (closed) throw new Error("Host is stopping.");
      await initialize();
      const { requestId: id, chatId, ...payload } = await prepare(request);
      const receipt = await runStore.mutateRunQueue({
        type: "enqueue",
        chatId,
        id,
        request: payload,
      });
      drain(chatId);
      if (receipt && !receipt.duplicate) onSubmitted(chatId, payload);
      return receipt;
    },
    async list(chatId) {
      await initialize();
      return runStore.runQueue(chatId);
    },
    // pause holds queued work and lets the live turn finish; stop also ends
    // the live turn and its delegated tasks. resume and retry never wait on a
    // live turn: a running worker picks the work up when its turn settles.
    async control({ chatId, action, id }) {
      if (action === "pause" || action === "stop") {
        await hold(chatId, action);
      } else {
        await initialize();
        await runStore.mutateRunQueue({ type: action, chatId, id });
        if (action === "resume" || action === "retry") drain(chatId);
      }
      return this.list(chatId);
    },
    cancelTask: (chatId) => hold(chatId, "cancel-task"),
    async close() {
      closed = true;
      turns.stopAll();
      await Promise.allSettled(workers.values());
    },
  };
}
