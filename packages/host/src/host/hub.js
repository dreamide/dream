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
import { promises as fs } from "node:fs";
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
  CHAT_KIND,
  isProjectKind,
  projectKindOf,
} from "@dream/protocol/project-kinds.js";
import { PROVIDER_IDS } from "@dream/protocol/provider-capabilities.js";
import { resolveModelChoice } from "../api/chat/run-config.js";
import { listProjectFiles } from "../api/project-git/files.js";
import { readProjectTextFile, writeHubFile } from "../api/project-text.js";
import { RouteError } from "../api/shared/json-route.js";
import {
  listToolApprovals,
  resolveToolApproval,
} from "../api/tool-approvals.js";
import {
  canCreateProject,
  grantOf,
  grantReaches,
  reachesAll,
} from "./auth/grants.js";
import { createHubRuns, defined, runOverrides } from "./hub-runs.js";
import { createHubWorktrees } from "./hub-worktrees.js";
import {
  createProjectFolder,
  ManagedFolderError,
  removeManagedFolders,
} from "./managed-folders.js";

export { RUN_WAIT_MAX_SECONDS } from "./hub-runs.js";

/** The most files one list answers. */
export const FILES_LIST_MAX = 5000;

const notFound = (what) => new RouteError(`${what} not found.`, 404);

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
 *   git?: Parameters<typeof createHubWorktrees>[0]["git"],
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
  git,
  providers = null,
}) {
  /** Whether `grant` reaches Project `projectId`; no Grant reaches all. */
  const reaches = (grant, projectId) =>
    !grant ||
    reachesAll(grant) ||
    grantReaches(grant, catalog.projectFacts(projectId));

  /**
   * Refuses a call that would make a Project the caller's Grant could not
   * then reach: one at a folder it names (its reach is by Project, not by
   * path), or any for a Grant that names its Projects.
   * @param {ReturnType<typeof grantOf> | undefined} grant
   * @param {{ path?: string }} spec
   */
  const assertMayCreate = (grant, spec) => {
    const verdict = canCreateProject(grant, {
      hasPath: spec.path !== undefined,
    });
    if (!verdict.ok) throw new RouteError(verdict.message, 403);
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

  /** The chats with a turn running, starting or waiting on its user. */
  const busyChatIds = async () => {
    const listing = await catalog.list();
    return new Set([
      ...(turns?.runningChatIds?.() ?? []),
      ...(listing.runningChatIds ?? []),
      ...(listing.awaitingApprovalChatIds ?? []),
    ]);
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
          : await worktrees.worktreeRecordAt(folder, projects);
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
      folder = await createProjectFolder({
        ...folders,
        files: spec.files ?? null,
        kind,
        name: spec.name ?? null,
        projectId: id,
      });
    } catch (error) {
      if (error instanceof ManagedFolderError) {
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
    await removeManagedFolders([made], {
      home: folders.home,
      owner: folders.owner,
    }).catch((error) => {
      console.warn(`[hub] Unable to remove the folder ${made.path}.`, error);
    });
  };

  /**
   * Removes `project` and every chat in it.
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

  const worktrees = createHubWorktrees({
    catalog,
    git,
    projectOrThrow,
    removeProject,
    busyChatIds,
    reaches,
    assertMayCreate,
  });
  const runs = createHubRuns(
    { catalog, scheduler, turns, runConfig, approvals, housekeeping },
    {
      projectOrThrow,
      chatOrThrow,
      prepareProject,
      discardMadeFolder,
      assertMayCreate,
      reaches,
    },
  );
  return {
    ...runs,
    ...worktrees.operations,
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
        ...runOverrides(input, grant),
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
     * as in Dream.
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
      return hostSettings.updateAndRead(change, { origin, secrets: true });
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
      return writeHubFile({
        projectPath: project.path,
        filePath,
        content,
        expectedContent,
      });
    },
  };
}
