// The host owns dispatch; clients submit durable intent and observe streams.
import { randomUUID } from "node:crypto";

/**
 * @param {{
 *   catalog: any, turns: any, execute: Function,
 *   prepare?: (request: any) => Promise<any>,
 *   onSubmitted?: (chatId: string, request: any) => void,
 * }} options
 *   `prepare`: a submitted request as it is queued, with what it leaves
 *   out filled in (api/chat/run-config.js).
 *   `onSubmitted`: told of each submission newly queued, as queued (the
 *   host titles a new chat from it: host/chat-housekeeping.js).
 */
export function createRunScheduler({
  catalog,
  turns,
  execute,
  prepare = async (request) => request,
  onSubmitted = () => {},
}) {
  const runStore = catalog.runs;
  let ready;
  let closed = false;
  let delegation;
  const workers = new Map();
  // SQLite owns Pause. These guards cover only the gap between a durable
  // claim and starting its turn, and Stop's work on live descendants.
  const claiming = new Map();
  const executing = new Map();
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
        const stopped = new Set();
        claiming.set(chatId, stopped);
        const run = await runStore.mutateRunQueue({ type: "claim", chatId });
        const mayStart = claiming.delete(chatId);
        if (!run || stopped.has(run.id)) return;
        if (closed || !mayStart) {
          // Held while claiming: it never started, so it goes back in line.
          await change(chatId, run.id, "queued");
          return;
        }
        executing.set(chatId, run.id);
        let status = "running";
        let scope;
        try {
          const ending = await turns
            .run({
              chatId,
              runId: run.id,
              run: async (signal) => {
                scope = delegation?.open(run, signal);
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
                    { fromIndex: submitted, origin: "host", runId: run.id },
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
                    runId: run.id,
                    signal,
                    orchestration: scope,
                    onChunk: async (chunk) => {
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
            // Before anything else is awaited: the chat is free again and its
            // tools die with it.
            .finally(() => {
              scope?.close();
            });
          if (ending.status === "interrupted") {
            await ended(chatId, run.id);
            return;
          }
          await change(chatId, run.id, "completed");
        } catch (error) {
          await change(
            chatId,
            run.id,
            "failed",
            error instanceof Error ? error.message : String(error),
          );
          return;
        } finally {
          executing.delete(chatId);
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
    // Fence a pending claim synchronously with submitting the write. A
    // different run may be active by the time the writer answers.
    async stopRun(chatId, id) {
      await initialize();
      claiming.get(chatId)?.add(id);
      const started = executing.get(chatId) === id;
      const stopped = await runStore.mutateRunQueue({
        type: "stop-run",
        chatId,
        id,
        executing: started,
      });
      if (started && stopped && executing.get(chatId) === id)
        turns.stop(chatId);
      // Children can outlive an attempt. Stop them even if a retry was
      // still queued or the parent finished as the stop reached the writer.
      for (const task of await runStore.delegatedTasks(chatId)) {
        if (task.parentRunId === id)
          await hold(task.childChatId, "cancel-task");
      }
    },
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
