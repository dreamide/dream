// Hub run receipts, idempotent submission and observation. A single
// in-flight map joins retries before the catalog can see the new run.
import { randomUUID } from "node:crypto";
import { createChatConfig } from "@dream/protocol/catalog-entries.js";
import { RouteError } from "../api/shared/json-route.js";

/** The longest a run read waits for its run to settle, in seconds. */
export const RUN_WAIT_MAX_SECONDS = 60;

/** A run's status as the Hub names it; the queue's own names otherwise. */
const RUN_STATUS = Object.freeze({
  cancelled: "stopped",
  completed: "finished",
});

/** Run statuses a caller waits through. */
const UNSETTLED = new Set(["queued", "running"]);

/** Run statuses whose turn runs now (one run per chat does). */
const LIVE = new Set(["running", "waiting"]);

/** How long stopping a run waits for its turn to end, at most. */
const STOP_WAIT_MS = 5_000;

/** `value` without the keys whose value is undefined. */
export const defined = (value) =>
  Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  );

/** The model fields an app may set on a run or a chat. */
const modelOverrides = (input) =>
  defined({
    model: input.model,
    modelSpeed: input.modelSpeed,
    permissionMode: input.permissionMode,
    provider: input.provider,
    reasoningEffort: input.reasoningEffort,
  });

/**
 * What a Grant's permission ceiling adds to a run's request: the field
 * run configuration caps its permission mode by (api/chat/run-config.js),
 * which its delegated tasks inherit with the rest of it.
 * @param {{ ceiling: string | null } | undefined} grant
 */
const ceilingOf = (grant) =>
  grant?.ceiling ? { grantCeiling: grant.ceiling } : {};

/** The same explicit options and permission ceiling apply when making a chat. */
export const runOverrides = (input, grant) => ({
  ...modelOverrides(input),
  ...ceilingOf(grant),
});

export function createHubRuns(
  { catalog, scheduler, turns, runConfig, approvals, housekeeping },
  {
    projectOrThrow,
    chatOrThrow,
    prepareProject,
    discardMadeFolder,
    assertMayCreate,
    reaches,
  },
) {
  /** Runs being started now, by request id: a repeat joins the first. */
  const starting = new Map();

  const runOrThrow = async (runId) => {
    const run = await catalog.getRun(runId);
    if (!run) throw new RouteError("Run not found.", 404);
    return run;
  };

  const describeRun = async (run) => ({
    approvals: approvals.list({ runId: run.id }),
    chatId: run.chatId,
    createdAt: run.createdAt,
    error: run.error ?? null,
    projectId: run.projectId,
    runId: run.id,
    status: RUN_STATUS[run.status] ?? run.status,
    text: run.status === "queued" ? null : await catalog.runReply(run.id),
    updatedAt: run.updatedAt,
  });

  /** Whether `run` has settled for a waiting caller (ended, or still awaiting an open approval). */
  const isSettledRun = (run) =>
    !UNSETTLED.has(run.status) &&
    !(
      run.status === "waiting" && approvals.list({ runId: run.id }).length === 0
    );

  /**
   * `run` once it settles (ends, or waits on its user; with `until`, once
   * that holds of its status), or as it is at `deadline`, or when `signal`
   * aborts.
   */
  const waitForRun = (
    run,
    deadline,
    signal,
    until = (_status, candidate) => isSettledRun(candidate),
  ) =>
    new Promise((resolve) => {
      let latest = run;
      let done = false;
      let reading = false;
      let again = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        stop();
        signal?.removeEventListener("abort", finish);
        resolve(latest);
      };
      const check = async () => {
        if (reading) {
          again = true;
          return;
        }
        reading = true;
        try {
          do {
            again = false;
            latest = (await catalog.getRun(run.id)) ?? latest;
            if (until(latest.status, latest)) finish();
          } while (again && !done);
        } catch (error) {
          console.warn("[hub] Unable to read a run.", error);
        } finally {
          reading = false;
        }
      };
      const stop = catalog.subscribe((event) => {
        const about =
          event.chatId === run.chatId ||
          (Array.isArray(event.chatIds) && event.chatIds.includes(run.chatId));
        if (about && (event.kind === "queue" || event.kind === "turn"))
          void check();
      });
      const timer = setTimeout(finish, Math.max(0, deadline - Date.now()));
      if (signal?.aborted) return finish();
      signal?.addEventListener("abort", finish, { once: true });
      void check();
    });

  const startNewRun = async (runId, input, origin, grant) => {
    const chat = input.chatId ? await chatOrThrow(input.chatId) : null;
    const prepared =
      chat || input.projectId ? {} : await prepareProject(input.project ?? {});
    const home =
      !chat && input.projectId
        ? await projectOrThrow(input.projectId)
        : prepared.project;
    const newProject = prepared.isNew ? home : null;
    // An existing Project gaining a worktree record still supplies defaults.
    const known = !newProject || prepared.existed ? home : null;
    let chatId, projectId, request;
    try {
      const settled = await runConfig.resolve({
        ...runOverrides(input, grant),
        ...(chat ? { chatId: chat.id } : {}),
        ...(known ? { projectId: known.id } : {}),
      });

      const newChat = chat
        ? null
        : createChatConfig(home, {
            model: settled.model,
            modelSpeed: settled.modelSpeed,
            permissionMode: settled.permissionMode,
            provider: settled.provider,
            reasoningEffort: settled.reasoningEffort,
            title: input.title,
          });
      chatId = chat?.id ?? newChat.id;
      projectId = chat?.projectId ?? home.id;
      const files = Array.isArray(input.files) ? input.files : [];
      const message = {
        id: randomUUID(),
        metadata: defined({
          createdAt: new Date().toISOString(),
          model: settled.model,
          modelSpeed: settled.modelSpeed,
          reasoningEffort: settled.reasoningEffort ?? undefined,
        }),
        parts: [
          ...files.map((file) =>
            defined({
              filename: file.filename,
              mediaType: file.mediaType,
              type: "file",
              url: file.url,
            }),
          ),
          ...(input.prompt ? [{ text: input.prompt, type: "text" }] : []),
        ],
        role: "user",
      };
      const {
        chatId: _chatId,
        requestId: _requestId,
        threadId: _threadId,
        ...configured
      } = settled;
      request = defined({
        ...configured,
        chatPrompt: newChat?.chatPrompt ?? configured.chatPrompt,
        message,
        projectId,
        projectReferences: [],
      });
      await catalog.startRun(
        {
          chat: newChat,
          ownerTokenId: grant?.tokenId ?? null,
          project: newProject,
          run: { chatId, id: runId, request },
        },
        { origin },
      );
    } catch (error) {
      await discardMadeFolder(prepared);
      throw error;
    }
    // Once committed, dispatch failures must never remove the Project.
    scheduler.dispatch(chatId);
    housekeeping?.submitted(chatId, request);
    return { chatId, projectId, runId, status: "queued" };
  };

  return {
    /**
     * Starts a run of `prompt` in a chat, in a new chat of a Project, or
     * in a new chat of a new Project (a Managed folder, or a folder by
     * path): what is new is created with the run, in one write. The same
     * `requestId` again answers the run it started.
     */
    async startRun(input, { grant, origin = null } = {}) {
      if (!input.chatId && !input.projectId) {
        assertMayCreate(grant, input.project ?? {});
      }
      const runId = input.requestId ?? randomUUID();
      /** Refuses a run this request may not answer with. */
      const assertSame = (started) => {
        if (
          (input.chatId && input.chatId !== started.chatId) ||
          (input.projectId && input.projectId !== started.projectId) ||
          !reaches(grant, started.projectId)
        ) {
          throw new RouteError(
            "That requestId already started a run somewhere else.",
            409,
          );
        }
      };
      const pending = starting.get(runId);
      if (pending) {
        // Another caller's, still starting: answered once it has, and
        // only if it is one this caller may name.
        const receipt = await pending;
        assertSame(receipt);
        return receipt;
      }
      const work = (async () => {
        const existing = await catalog.getRun(runId);
        if (existing) {
          assertSame(existing);
          return {
            chatId: existing.chatId,
            projectId: existing.projectId,
            runId,
            status: RUN_STATUS[existing.status] ?? existing.status,
          };
        }
        return startNewRun(runId, input, origin, grant);
      })();
      starting.set(runId, work);
      try {
        return await work;
      } finally {
        starting.delete(runId);
      }
    },

    /**
     * A run: its status, its reply's text and the approvals it waits on.
     * With `wait` (seconds, at most RUN_WAIT_MAX_SECONDS), answered once
     * the run ends or waits on its user, or when the time is up.
     * @param {{ runId: string, wait?: number }} input
     * @param {{ signal?: AbortSignal }} [options]
     */
    async getRun({ runId, wait = 0 }, { signal } = {}) {
      let run = await runOrThrow(runId);
      const seconds = Math.min(Math.max(0, wait), RUN_WAIT_MAX_SECONDS);
      if (seconds > 0 && !isSettledRun(run)) {
        run = await waitForRun(run, Date.now() + seconds * 1000, signal);
      }
      return describeRun(run);
    },

    /**
     * Stops a run: a queued one never starts, a live one ends. Answered
     * once it has ended, or as it is after a few seconds.
     */
    async stopRun({ runId }) {
      const run = await runOrThrow(runId);
      if (run.status === "queued" || LIVE.has(run.status)) {
        await scheduler.stopRun(run.chatId, run.id);
        await waitForRun(
          run,
          Date.now() + STOP_WAIT_MS,
          undefined,
          (status) => !LIVE.has(status),
        );
      }
      return describeRun(await runOrThrow(runId));
    },

    /**
     * The run's turn stream (the AI SDK UI message stream; from byte `from`
     * when `turnId` names its turn), or null when its turn is not running.
     */
    async runEvents({ runId, from, turnId }) {
      const run = await runOrThrow(runId);
      if (!LIVE.has(run.status)) return null;
      return turns.resume(run.chatId, {
        runId,
        from: from ?? null,
        turnId: turnId ?? null,
      });
    },
  };
}
