// The Hub: what the Host does for any app that points at it, as one
// service the Hub API's Operations call (api/hub/operations.js). An app
// names what it wants (a prompt, where to run it); the Host makes the ids,
// folders, Projects and chats, settles the model and permissions by the
// run configuration's order (api/chat/run-config.js), and finishes the
// work a client used to: titles, worktree records, checkpoints
// (chat-housekeeping.js).
//
// Every write goes through the host catalog, so every client hears of it
// as it hears of any other change, stamped with the `origin` of the caller
// that asked (its echo is skipped).
import { randomUUID } from "node:crypto";
import { promises as fs, constants as fsConstants } from "node:fs";
import path from "node:path";
import {
  createChatConfig,
  normalizeProjectPathKey,
} from "@dream/protocol/catalog-entries.js";
import { DEFAULT_HOST_SETTINGS } from "@dream/protocol/host-settings.js";
import {
  getModelsForProvider,
  isProviderEnabled,
} from "@dream/protocol/model-selection.js";
import {
  BOT_KIND,
  CHAT_KIND,
  isProjectKind,
  projectKindOf,
} from "@dream/protocol/project-kinds.js";
import { PROVIDER_IDS } from "@dream/protocol/provider-capabilities.js";
import { resolveModelChoice } from "../api/chat/run-config.js";
import {
  canonicalProjectRoot,
  listProjectFiles,
  resolveProjectPath as resolveInProject,
} from "../api/project-git/files.js";
import {
  createProjectGitWorktree,
  forgetProjectGitWorktree,
  listProjectGitWorktrees,
  mergeProjectGitWorktree,
  WorktreeNotFoundError,
} from "../api/project-git/worktree-lifecycle.js";
import { readProjectTextFile } from "../api/project-git-routes.js";
import { RouteError } from "../api/shared/json-route.js";
import {
  listToolApprovals,
  resolveToolApproval,
} from "../api/tool-approvals.js";
import { grantOf, grantReaches, reachesAll } from "./auth/grants.js";
import {
  ChatFolderError,
  createChatFolder,
  removeChatFolders,
} from "./chat-folders.js";
import {
  createKindFolder,
  ManagedFolderError,
  removeKindFolders,
} from "./managed-folders.js";

/** The longest a run read waits for its run to settle, in seconds. */
export const RUN_WAIT_MAX_SECONDS = 60;

/** The most files one list answers. */
export const FILES_LIST_MAX = 5000;

/** The largest file the Hub writes, in bytes. */
export const FILE_WRITE_MAX_BYTES = 5 * 1024 * 1024;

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

const notFound = (what) => new RouteError(`${what} not found.`, 404);

/** The text of `message`'s text parts, or null when it has none. */
const textOf = (message) => {
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  const text = parts
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text.trim())
    .filter(Boolean)
    .join("\n\n");
  return text || null;
};

/** `value` without the keys whose value is undefined. */
const defined = (value) =>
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

/**
 * The path of `relative` inside `root`, which need not exist yet; refused
 * when it, or the nearest part of it that exists, leads outside `root`'s
 * real location. A link is followed, and one that leads nowhere is refused:
 * writing through it would make its target, wherever that is.
 */
const resolveWritablePath = async (root, relative) => {
  const realRoot = await fs.realpath(root);
  const target = resolveInProject(realRoot, relative);
  let existing = target;
  // The nearest part that exists, a link included, without following it.
  while (!(await fs.lstat(existing).catch(() => null))) {
    const parent = path.dirname(existing);
    if (parent === existing)
      throw new RouteError(`${relative} is not in the Project.`, 400);
    existing = parent;
  }
  const real = await fs.realpath(existing).catch(() => null);
  if (!real) {
    throw new RouteError(`${relative} leads outside the Project.`, 400);
  }
  resolveInProject(realRoot, real);
  return target;
};

/**
 * @param {{
 *   catalog: any,
 *   scheduler: any,
 *   turns: any,
 *   runConfig: { resolve: (request: any) => Promise<any> },
 *   hostSettings?: any,
 *   housekeeping?: { submitted: (chatId: string, request: any) => void } | null,
 *   describeHost?: () => object,
 *   approvals?: { list: typeof listToolApprovals, answer: typeof resolveToolApproval },
 *   folders?: { home?: string, owner?: string | null, findGitTopLevel?: (folder: string) => Promise<string | null> },
 *   git?: {
 *     create: typeof createProjectGitWorktree,
 *     merge: typeof mergeProjectGitWorktree,
 *     forget: typeof forgetProjectGitWorktree,
 *     list: typeof listProjectGitWorktrees,
 *   },
 *   providers?: { checkReady: (provider: string) => Promise<{ message: string } | null> },
 * }} options
 *   `folders`: where Managed folders are made (the defaults: the user's
 *   home, this host's tag). `git`, `providers`, `approvals`: the real ones
 *   by default; tests replace them.
 */
export function createHub({
  catalog,
  scheduler,
  turns,
  runConfig,
  hostSettings = null,
  housekeeping = null,
  describeHost = () => ({}),
  approvals = { answer: resolveToolApproval, list: listToolApprovals },
  folders = {},
  git = {
    create: createProjectGitWorktree,
    forget: forgetProjectGitWorktree,
    list: listProjectGitWorktrees,
    merge: mergeProjectGitWorktree,
  },
  providers = null,
}) {
  /** Runs being started now, by request id: a repeat joins the first. */
  const starting = new Map();

  /** Whether `grant` reaches Project `projectId`; no Grant reaches all. */
  const reaches = (grant, projectId) =>
    !grant ||
    reachesAll(grant) ||
    grantReaches(grant, catalog.projectFacts?.(projectId));

  /**
   * Refuses a call that would make a Project the caller's Grant could not
   * then reach: one at a folder it names (its reach is by Project, not by
   * path), or any for a Grant that names its Projects.
   * @param {ReturnType<typeof grantOf> | undefined} grant
   * @param {{ path?: string }} spec
   */
  const assertMayCreate = (grant, spec) => {
    if (!grant || reachesAll(grant)) return;
    if (grant.reach.mode !== "own") {
      throw new RouteError(
        "This token reaches only the Projects it names: it cannot make one.",
        403,
      );
    }
    if (spec.path !== undefined) {
      throw new RouteError(
        "A Project at a folder needs a token that reaches every Project; name a kind instead.",
        403,
      );
    }
  };

  const settings = async () =>
    hostSettings
      ? (await hostSettings.forRun()).settings
      : DEFAULT_HOST_SETTINGS;

  const projectOrThrow = async (projectId) => {
    const project = await catalog.getProject(projectId);
    if (!project) throw notFound("Project");
    return project;
  };

  /** The chat; an archived one only with `archived`. */
  const chatOrThrow = async (chatId, { archived = false } = {}) => {
    const chat = await catalog.getChat(chatId);
    if (!chat || (chat.deletedAt && !archived)) throw notFound("Chat");
    return chat;
  };

  const runOrThrow = async (runId) => {
    const run = await catalog.getRun(runId);
    if (!run) throw notFound("Run");
    return run;
  };

  /** The chats with a turn running, starting or waiting on its user. */
  const busyChatIds = async () => {
    const listing = await catalog.list();
    return new Set([
      ...(turns?.runningChatIds?.() ?? []),
      ...(listing.runningChatIds ?? []),
      ...(listing.awaitingApprovalChatIds ?? []),
    ]);
  };

  /**
   * The worktree record of `folder` when it is a linked worktree of a
   * repository (on a branch): its main checkout, and the Project there as
   * its parent when there is one. Null for any other folder.
   * @param {string} folder
   * @param {any[]} projects
   */
  const worktreeRecordAt = async (folder, projects) => {
    const listing = await git.list(folder).catch(() => null);
    if (!listing?.isRepo || !listing.mainWorktreePath) return null;
    const key = normalizeProjectPathKey(canonicalProjectRoot(folder));
    const mainKey = normalizeProjectPathKey(
      canonicalProjectRoot(listing.mainWorktreePath),
    );
    const entry = listing.worktrees.find(
      (worktree) =>
        normalizeProjectPathKey(canonicalProjectRoot(worktree.path)) === key,
    );
    if (!entry?.branch || mainKey === key) return null;
    const parent = projects.find(
      (project) =>
        !project.worktree &&
        normalizeProjectPathKey(canonicalProjectRoot(project.path)) === mainKey,
    );
    return {
      baseRef: null,
      branch: entry.branch,
      createdAt: new Date().toISOString(),
      kind: "worktree",
      mainWorktreePath: listing.mainWorktreePath,
      managed: entry.appManaged === true,
      parentProjectId: parent?.id ?? null,
      repoRoot: listing.repoRoot,
    };
  };

  /** A new Project's record, on the Host's default model. */
  const projectRecord = async ({
    id = randomUUID(),
    path: folder,
    name,
    standalone = null,
    app,
  }) => {
    const choice = resolveModelChoice({}, { settings: await settings() });
    return defined({
      app,
      browserUrl: "",
      icon: null,
      id,
      model: choice.model,
      modelSpeed: choice.modelSpeed,
      name: name?.trim() || path.basename(folder),
      path: folder,
      provider: choice.provider,
      reasoningEffort: choice.reasoningEffort,
      runCommand: "pnpm dev",
      standalone,
      worktree: null,
    });
  };

  /**
   * Where a new run or Project goes: the Project at `path` (an existing one,
   * or a new one there), or a new Managed folder of `kind` (a standalone
   * chat's when none is named). Folders are made here; the Project is
   * returned unsaved (`isNew`) for the caller to write; `existed` when it
   * was already there (and only its worktree record is new).
   * @param {{ path?: string, kind?: string, name?: string, files?: Record<string, string>, app?: unknown }} spec
   */
  const prepareProject = async (spec = {}) => {
    if (spec.path !== undefined) {
      if (!path.isAbsolute(spec.path)) {
        throw new RouteError("path must be absolute on the Host.", 400);
      }
      const folder = path.resolve(spec.path);
      const stats = await fs.stat(folder).catch(() => null);
      if (!stats?.isDirectory()) {
        throw new RouteError(`${folder} is not a folder on the Host.`, 400);
      }
      const key = normalizeProjectPathKey(folder);
      const { projects } = await catalog.list();
      const known = projects.find(
        (project) => normalizeProjectPathKey(project.path) === key,
      );
      // A linked worktree is recorded as one; a record made when the
      // worktree was created (its base branch) is kept.
      const worktree =
        known?.worktree || known?.standalone
          ? null
          : await worktreeRecordAt(folder, projects);
      if (known) {
        return worktree
          ? { existed: true, isNew: true, project: { ...known, worktree } }
          : { existed: true, isNew: false, project: known };
      }
      return {
        isNew: true,
        project: {
          ...(await projectRecord({
            app: spec.app,
            name: spec.name,
            path: folder,
          })),
          worktree,
        },
      };
    }
    const kind = spec.kind ?? CHAT_KIND;
    if (kind === BOT_KIND) {
      throw new RouteError("A Bot's Project is made with the Bot.", 400);
    }
    if (kind === CHAT_KIND && spec.files) {
      throw new RouteError(
        "A standalone chat's folder starts empty: name a kind for seed files.",
        400,
      );
    }
    if (!isProjectKind(kind)) {
      throw new RouteError(`${kind} is not a Project kind.`, 400);
    }
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    let folder;
    try {
      folder =
        kind === CHAT_KIND
          ? await createChatFolder({ ...folders, projectId: id })
          : await createKindFolder({
              ...folders,
              files: spec.files ?? null,
              kind,
              name: spec.name ?? null,
              projectId: id,
            });
    } catch (error) {
      if (
        error instanceof ChatFolderError ||
        error instanceof ManagedFolderError
      ) {
        throw new RouteError(
          error.message,
          error.code === "exists" || error.code === "inside-git" ? 409 : 400,
        );
      }
      throw error;
    }
    return {
      isNew: true,
      made: { id, kind, path: folder.path },
      project: await projectRecord({
        app: spec.app,
        id,
        name: spec.name,
        path: folder.path,
        standalone: { createdAt, kind },
      }),
    };
  };

  /**
   * Removes the Managed folder `prepareProject` made for a Project that was
   * then not saved. Best effort: a sweep removes an empty one later.
   * @param {{ made?: { id: string, kind: string, path: string } }} prepared
   */
  const discardMadeFolder = async ({ made }) => {
    if (!made) return;
    const options = { home: folders.home, owner: folders.owner };
    await (made.kind === CHAT_KIND
      ? removeChatFolders([made.path], options)
      : removeKindFolders([made], options)
    ).catch((error) => {
      console.warn(`[hub] Unable to remove the folder ${made.path}.`, error);
    });
  };

  /**
   * Removes `project` and every chat in it; false for one that stays (a
   * Bot's, which only its Bot removes).
   */
  const removeProject = async (project, origin) => {
    const listing = await catalog.list();
    const chatIds = listing.chats
      .filter((chat) => chat.projectId === project.id)
      .map((chat) => chat.id);
    const busy = await busyChatIds();
    if (chatIds.some((chatId) => busy.has(chatId))) {
      throw new RouteError(
        "A chat in that project is still working. Stop it first.",
        409,
      );
    }
    const result = await catalog.applyChanges(
      { removedChatIds: chatIds, removedProjectIds: [project.id] },
      { origin },
    );
    return result.removedProjectIds.includes(project.id);
  };

  /**
   * The final text of `run`'s reply: the last assistant message between its
   * own message and the next one a user sent. Null while it has none, or
   * when its message is no longer among the chat's latest.
   */
  const replyTextOf = async (run) => {
    if (run.status === "queued") return null;
    const page = await catalog.transcriptPage({
      chatId: run.chatId,
      limit: 40,
    });
    const messages = Array.isArray(page?.messages) ? page.messages : [];
    const promptId = run.request?.message?.id;
    const start = messages.findIndex((message) => message?.id === promptId);
    if (start < 0) return null;
    const after = messages.slice(start + 1);
    const next = after.findIndex((message) => message?.role === "user");
    const reply = (next < 0 ? after : after.slice(0, next)).findLast(
      (message) => message?.role === "assistant",
    );
    return reply ? textOf(reply) : null;
  };

  const describeRun = async (run) => ({
    approvals: approvals.list({ chatIds: [run.chatId] }),
    chatId: run.chatId,
    createdAt: run.createdAt,
    error: run.error ?? null,
    projectId: run.projectId,
    runId: run.id,
    status: RUN_STATUS[run.status] ?? run.status,
    text: await replyTextOf(run),
    updatedAt: run.updatedAt,
  });

  /** Whether `run` has settled for a waiting caller (ended, or still awaiting an open approval). */
  const isSettledRun = (run) =>
    !UNSETTLED.has(run.status) &&
    !(
      run.status === "waiting" &&
      approvals.list({ chatIds: [run.chatId] }).length === 0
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
    let chat = null;
    let project = null;
    let newProject = null;
    let prepared = {};
    if (input.chatId) {
      chat = await chatOrThrow(input.chatId);
    } else if (input.projectId) {
      project = await projectOrThrow(input.projectId);
    } else {
      prepared = await prepareProject(input.project ?? {});
      // A known Project gaining its worktree record is written again.
      if (prepared.isNew) newProject = prepared.project;
      else project = prepared.project;
    }
    const progress = { saved: false };
    try {
      return await startRunIn(runId, input, origin, {
        chat,
        grant,
        // A known Project's own defaults apply, even while it is rewritten.
        known: project ?? (prepared.existed ? newProject : null),
        newProject,
        progress,
        project,
      });
    } catch (error) {
      // A folder made for a Project that was never saved goes again.
      if (!progress.saved) await discardMadeFolder(prepared);
      throw error;
    }
  };

  const startRunIn = async (
    runId,
    input,
    origin,
    { chat, grant, known, newProject, progress, project },
  ) => {
    const settled = await runConfig.resolve({
      ...modelOverrides(input),
      ...ceilingOf(grant),
      ...(chat ? { chatId: chat.id } : {}),
      ...(known ? { projectId: known.id } : {}),
    });
    const home = project ?? newProject;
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
    const chatId = chat?.id ?? newChat.id;
    const projectId = chat?.projectId ?? home.id;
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
    const request = defined({
      ...configured,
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
    progress.saved = true;
    scheduler.dispatch(chatId);
    housekeeping?.submitted(chatId, request);
    return { chatId, projectId, runId, status: "queued" };
  };

  return {
    /** Who this Host is and what the caller may do. */
    describe: ({ grant = grantOf(null) } = {}) => ({
      ...describeHost(),
      grant: {
        ceiling: grant.ceiling,
        reach: grant.reach,
        scopes: [...grant.scopes],
      },
    }),

    /**
     * Throws not found unless what an Operation names (by its `reach`,
     * api/hub/operations.js) is in `grant`'s reach. A name that is not
     * found at all is left to the Operation to answer.
     * @param {string} kind
     * @param {Record<string, any>} input
     * @param {ReturnType<typeof grantOf>} grant
     */
    async assertReach(kind, input, grant) {
      if (reachesAll(grant)) return;
      if (kind === "every") {
        throw new RouteError(
          "This token reaches only some Projects: this needs one that reaches every Project.",
          403,
        );
      }
      const check = (projectId, what) => {
        if (projectId && !reaches(grant, projectId)) throw notFound(what);
      };
      if (kind === "project" || (kind === "start" && input.projectId)) {
        check(input.projectId, "Project");
      }
      if (kind === "chat" || (kind === "start" && input.chatId)) {
        check((await catalog.getChat(input.chatId))?.projectId, "Chat");
      }
      if (kind === "run") {
        check((await catalog.getRun(input.runId))?.projectId, "Run");
      }
      if (kind === "approval") {
        const pending = approvals
          .list({})
          .find((approval) => approval.id === input.approvalId);
        const chat = pending?.chatId
          ? await catalog.getChat(pending.chatId)
          : null;
        // An approval with no chat is no Project's: only a Grant that
        // reaches all answers it.
        if (pending && !chat) throw notFound("Approval");
        check(chat?.projectId, "Approval");
      }
    },

    /** Each Provider: whether it is enabled and ready, and its models. */
    async listModels() {
      const current = await settings();
      return {
        providers: await Promise.all(
          PROVIDER_IDS.map(async (id) => {
            const problem = providers
              ? await providers.checkReady(id).catch((error) => ({
                  message: error?.message ?? String(error),
                }))
              : null;
            return {
              enabled: isProviderEnabled(id, current),
              id,
              models: getModelsForProvider(id, current),
              ready: !problem,
              readyProblem: problem?.message ?? null,
            };
          }),
        ),
      };
    },

    async listProjects({ kinds } = {}, { grant } = {}) {
      const { projects } = await catalog.list();
      const shown = kinds?.length ? new Set(kinds) : null;
      return {
        projects: projects.filter(
          (project) =>
            (!shown || shown.has(projectKindOf(project.standalone))) &&
            reaches(grant, project.id),
        ),
      };
    },

    async getProject({ projectId }) {
      return { project: await projectOrThrow(projectId) };
    },

    /**
     * A Project at a folder, or in a new Managed folder of a kind. One
     * already at that folder is answered as it is (`created: false`).
     */
    async createProject(spec, { grant, origin = null } = {}) {
      if (spec.path === undefined && spec.kind === undefined) {
        throw new RouteError("Name a path or a kind.", 400);
      }
      assertMayCreate(grant, spec);
      const prepared = await prepareProject(spec);
      if (!prepared.isNew) return { created: false, project: prepared.project };
      const result = await catalog
        .applyChanges(
          { projects: [prepared.project] },
          { origin, ownerTokenId: grant?.tokenId ?? null },
        )
        .catch(async (error) => {
          await discardMadeFolder(prepared);
          throw error;
        });
      if (!result.projectIds.includes(prepared.project.id)) {
        await discardMadeFolder(prepared);
        const taken = result.conflicts?.[0]?.existingId;
        if (taken)
          return { created: false, project: await projectOrThrow(taken) };
        throw new RouteError("Unable to create the project.", 400);
      }
      return {
        created: !prepared.existed,
        project: await projectOrThrow(prepared.project.id),
      };
    },

    async updateProject({ projectId, ...change }, { origin = null } = {}) {
      const project = await projectOrThrow(projectId);
      const next = { ...project, ...defined(change) };
      if (change.model !== undefined && change.provider === undefined) {
        next.provider = resolveModelChoice(
          { model: change.model },
          { project, settings: await settings() },
        ).provider;
      }
      await catalog.applyChanges({ projects: [next] }, { origin });
      return { project: await projectOrThrow(projectId) };
    },

    async removeProject({ projectId }, { origin = null } = {}) {
      return {
        removed: await removeProject(await projectOrThrow(projectId), origin),
      };
    },

    async listChats({ projectId, archived = false } = {}, { grant } = {}) {
      const { chats } = await catalog.list();
      return {
        chats: chats.filter(
          (chat) =>
            (!projectId || chat.projectId === projectId) &&
            (archived || !chat.deletedAt) &&
            reaches(grant, chat.projectId),
        ),
      };
    },

    /** A chat and a page of its transcript, newest messages last. */
    async getChat({ chatId, before, limit }) {
      const chat = await chatOrThrow(chatId, { archived: true });
      return {
        chat,
        transcript: await catalog.transcriptPage(
          defined({ before, chatId, limit }),
        ),
      };
    },

    /** A chat in a Project, on the model the run configuration settles. */
    async createChat(
      { projectId, title, ...input },
      { grant, origin = null } = {},
    ) {
      const project = await projectOrThrow(projectId);
      const settled = await runConfig.resolve({
        ...modelOverrides(input),
        ...ceilingOf(grant),
        projectId,
      });
      const chat = createChatConfig(project, {
        model: settled.model,
        modelSpeed: settled.modelSpeed,
        permissionMode: settled.permissionMode,
        provider: settled.provider,
        reasoningEffort: settled.reasoningEffort,
        title,
      });
      const result = await catalog.applyChanges({ chats: [chat] }, { origin });
      if (!result.chatIds.includes(chat.id)) throw notFound("Project");
      return { chat: await chatOrThrow(chat.id) };
    },

    /**
     * Removes a chat; a standalone chat's Project goes with its last chat,
     * as in Dream. A Bot's home chat stays.
     */
    async removeChat({ chatId }, { origin = null } = {}) {
      const chat = await chatOrThrow(chatId, { archived: true });
      if ((await busyChatIds()).has(chatId)) {
        throw new RouteError("The chat is still working. Stop it first.", 409);
      }
      const project = await catalog.getProject(chat.projectId);
      const { chats } = await catalog.list();
      const lastOfStandalone =
        projectKindOf(project?.standalone) === CHAT_KIND &&
        !chats.some(
          (other) => other.projectId === chat.projectId && other.id !== chatId,
        );
      const result = await catalog.applyChanges(
        {
          removedChatIds: [chatId],
          removedProjectIds: lastOfStandalone ? [chat.projectId] : [],
        },
        { origin },
      );
      return { removed: result.removedChatIds.includes(chatId) };
    },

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
      let run = await runOrThrow(runId);
      if (run.status === "queued") {
        await scheduler.control({
          action: "cancel",
          chatId: run.chatId,
          id: run.id,
        });
        run = await runOrThrow(runId);
      }
      // Live, or it started before the cancel reached it.
      if (LIVE.has(run.status)) {
        await scheduler.control({ action: "stop", chatId: run.chatId });
        run = await waitForRun(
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
        from: from ?? null,
        turnId: turnId ?? null,
      });
    },

    async listApprovals({ chatId } = {}, { grant } = {}) {
      const pending = approvals.list(chatId ? { chatIds: [chatId] } : {});
      if (!grant || reachesAll(grant)) return { approvals: pending };
      const reached = [];
      for (const approval of pending) {
        const chat = approval.chatId
          ? await catalog.getChat(approval.chatId)
          : null;
        if (chat && reaches(grant, chat.projectId)) reached.push(approval);
      }
      return { approvals: reached };
    },

    async answerApproval({ approvalId, approved, reason, scope }) {
      const answer = await approvals.answer({
        approved,
        id: approvalId,
        reason: reason ?? null,
        scope: scope ?? "once",
      });
      if (!answer.handled) throw notFound("Approval");
      return { answered: true };
    },

    /**
     * A git worktree of a Project's repository on a new branch, and its
     * Project: named and configured after its parent, recorded as its
     * worktree.
     */
    async createWorktree(
      { projectId, branchName, baseRef },
      { grant, origin = null } = {},
    ) {
      // A worktree is a new Project: only for a Grant that may make one.
      // A worktree of a token's own Project is that token's too.
      assertMayCreate(grant, {});
      const ownerTokenId = grant?.tokenId ?? null;
      const parent = await projectOrThrow(projectId);
      const created = await git.create(parent.path, {
        baseRef: baseRef ?? "",
        branchName,
      });
      const project = {
        browserUrl: parent.browserUrl ?? "",
        icon: null,
        id: randomUUID(),
        model: parent.model,
        modelSpeed: parent.modelSpeed,
        name: `${parent.name} / ${created.branch}`,
        path: created.path,
        provider: parent.provider,
        reasoningEffort: parent.reasoningEffort ?? null,
        runCommand: parent.runCommand ?? "pnpm dev",
        standalone: null,
        worktree: {
          baseRef: created.baseRef,
          branch: created.branch,
          createdAt: new Date().toISOString(),
          kind: "worktree",
          mainWorktreePath: created.mainWorktreePath,
          managed: true,
          parentProjectId: parent.id,
          repoRoot: created.repoRoot,
        },
      };
      let result = await catalog.applyChanges(
        { projects: [project] },
        { origin, ownerTokenId },
      );
      // A Project left at that folder by a worktree removed outside Dream
      // becomes this one; not for a Grant that reaches only some Projects,
      // which that one may not be among.
      const stale = result.conflicts?.[0]?.existingId;
      if (stale && grant && !reachesAll(grant)) {
        await git
          .forget(created.mainWorktreePath, {
            branch: created.branch,
            deleteBranch: false,
            force: true,
            worktreePath: created.path,
          })
          .catch(() => undefined);
        throw new RouteError(
          `Another project already uses ${created.path}.`,
          409,
        );
      }
      if (stale) {
        project.id = stale;
        result = await catalog.applyChanges(
          { projects: [project] },
          { origin },
        );
      }
      if (!result.projectIds.includes(project.id)) {
        throw new RouteError("Unable to record the worktree's project.", 500);
      }
      return { project: await projectOrThrow(project.id), worktree: created };
    },

    /**
     * Finishes a worktree Project: merges its branch into its base, removes
     * the worktree and its Project, or both (a removal only after a merge
     * that went through).
     */
    async finishWorktree(
      {
        projectId,
        merge = true,
        remove = true,
        deleteBranch = false,
        acknowledgeUncommitted = false,
        force = false,
        confirmedBranchHead = null,
      },
      { grant, origin = null } = {},
    ) {
      const project = await projectOrThrow(projectId);
      if (!project.worktree) {
        throw new RouteError("That project is not a worktree.", 400);
      }
      // Merging and removing change its main checkout too: that is its
      // parent Project's, which must be in reach.
      if (!reaches(grant, project.worktree.parentProjectId ?? undefined)) {
        throw new RouteError(
          "This token does not reach the worktree's parent Project.",
          403,
        );
      }
      let merged = null;
      if (merge) {
        merged = await git.merge(project.path, {
          acknowledgeUncommitted,
          baseRef: project.worktree.baseRef ?? null,
        });
        if (merged.status !== "merged") {
          return { merge: merged, removal: null, removed: false };
        }
      }
      if (!remove) return { merge: merged, removal: null, removed: false };
      const busy = await busyChatIds();
      const { chats } = await catalog.list();
      if (
        chats.some((chat) => chat.projectId === projectId && busy.has(chat.id))
      ) {
        throw new RouteError(
          "A chat in that worktree is still working. Stop it first.",
          409,
        );
      }
      let removal;
      try {
        removal = await git.forget(project.worktree.mainWorktreePath, {
          branch: project.worktree.branch,
          confirmedBranchHead,
          deleteBranch,
          force,
          worktreePath: project.path,
        });
      } catch (error) {
        // Git had already forgotten it: as gone as a removal leaves it.
        if (!(error instanceof WorktreeNotFoundError)) throw error;
        removal = null;
      }
      return {
        merge: merged,
        removal,
        removed: await removeProject(project, origin),
      };
    },

    /** The Host settings; secret values only with `secrets`. */
    async readSettings({ secrets = false } = {}) {
      if (!hostSettings) throw notFound("Host settings");
      return hostSettings.read({ secrets });
    },

    /** Changes the Host settings (only a `manage` caller reaches this). */
    async updateSettings(
      { origin: _named, ...change },
      { origin = null } = {},
    ) {
      if (!hostSettings) throw notFound("Host settings");
      await hostSettings.update(change, { origin });
      return hostSettings.read({ secrets: true });
    },

    async listFiles({ projectId, directory, maxResults }, { signal } = {}) {
      const project = await projectOrThrow(projectId);
      const files = await listProjectFiles(
        project.path,
        directory ?? "",
        Math.min(maxResults ?? 1000, FILES_LIST_MAX),
        signal,
      );
      return { count: files.length, files };
    },

    async readFile({ projectId, path: filePath, startLine, endLine }) {
      const project = await projectOrThrow(projectId);
      return readProjectTextFile({
        endLine,
        filePath,
        projectPath: project.path,
        startLine,
      });
    },

    /**
     * Writes a text file in a Project, creating it and its folders when
     * new. With `expectedContent`, refused when the file on disk is not
     * that (or is missing).
     */
    async writeFile({ projectId, path: filePath, content, expectedContent }) {
      const project = await projectOrThrow(projectId);
      if (Buffer.byteLength(content, "utf8") > FILE_WRITE_MAX_BYTES) {
        throw new RouteError("That file is too large to write here.", 413);
      }
      const target = await resolveWritablePath(project.path, filePath);
      if (expectedContent !== undefined) {
        const current = await fs.readFile(target, "utf8").catch(() => null);
        if (current !== expectedContent) {
          throw new RouteError(
            "The file changed on disk. Read it again before writing.",
            409,
          );
        }
      }
      const stats = await fs.stat(target).catch(() => null);
      if (stats && !stats.isFile()) {
        throw new RouteError(`Not a file: ${filePath}`, 400);
      }
      if (stats) {
        await fs.access(target, fsConstants.W_OK).catch(() => {
          throw new RouteError(`${filePath} is read-only.`, 403);
        });
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, "utf8");
      return {
        bytes: Buffer.byteLength(content, "utf8"),
        created: !stats,
        path: filePath,
      };
    },
  };
}
