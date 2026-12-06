// The Hub API's Operations: what any app may ask of a Host, defined once.
// Each is a row: its name, its HTTP binding (a row of the route table,
// shared/host-routes.js, marked `hub`, whose `remote` is the scope it
// needs), its input and output schemas, whether it is offered over MCP, a
// description written for whoever calls it, and what it runs on the Hub
// service (host/hub.js). hub-routes.js registers the HTTP binding from
// these rows; an MCP binding reads the same ones.
//
// An input is one object: the route's path parameters, its query and its
// JSON body together. The caller supplies what it wants and where; ids,
// folders, models, permissions, titles and timestamps are the Host's.
import { z } from "zod";
import { HOST_ROUTES } from "../../shared/host-routes.js";
import { PERMISSION_MODES } from "../../shared/host-settings.js";
import { PROVIDER_IDS } from "../../shared/provider-capabilities.js";
import { hostSettingsWriteSchema } from "../host-settings-routes.js";

/**
 * @typedef {{
 *   principal: { scopes: readonly string[] },
 *   grant: ReturnType<typeof import("../../host/auth/grants.js").grantOf>,
 *   origin: string | null,
 *   signal?: AbortSignal,
 *   mayManage: boolean,
 *   streamEvents?: (options: { cursor: string | null, kinds: string[] | null }) => Response,
 * }} OperationContext
 *   `grant`: what the caller's credential allows (host/auth/grants.js).
 *   `origin`: the client that asked, named in the catalog events its
 *   writes make. `mayManage`: whether the caller may manage the Host.
 *   `streamEvents`: the catalog channel as server-sent events (HTTP only).
 */

/**
 * @typedef {{
 *   name: string,
 *   route: import("../../shared/host-routes.js").HostRouteName,
 *   scope: string,
 *   mcp: boolean,
 *   reach: "host" | "every" | "list" | "create" | "start" | "project" | "chat" | "run" | "approval",
 *   description: string,
 *   status?: number,
 *   input: z.ZodType,
 *   output: z.ZodType | null,
 *   run: (hub: ReturnType<typeof import("../../host/hub.js").createHub>, input: any, context: OperationContext) => unknown,
 * }} HubOperation
 *   `status`: the HTTP status of a success (200 when omitted). `output`:
 *   null for an Operation that answers with a stream. `reach`: how the
 *   caller's Project reach applies, checked before it runs
 *   (api/hub/hub-routes.js): `project`, `chat`, `run` and `approval` name
 *   one by its id, which must be in reach; `list` answers only what is in
 *   reach; `create` and `start` may make a Project, which is the caller's;
 *   `host` is about the Host, not any Project; `every` changes what every
 *   Project's runs get, so only a Grant that reaches every Project may.
 */

const id = z.string().trim().min(1).max(200);
const text = z.string().max(200);
/** A query flag: `true` or `false`, or a JSON boolean. */
const flag = z.preprocess(
  (value) => (value === "true" ? true : value === "false" ? false : value),
  z.boolean(),
);
/** A query list: comma separated, or a JSON array. */
const list = z.preprocess(
  (value) =>
    typeof value === "string"
      ? value
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      : value,
  z.array(text).max(50),
);

/** What an app may choose about a run's model and permissions. */
const modelChoice = {
  model: z.string().trim().min(1).max(200).optional(),
  modelSpeed: z.enum(["standard", "fast"]).optional(),
  permissionMode: z.enum(PERMISSION_MODES).optional(),
  provider: z.enum(PROVIDER_IDS).optional(),
  reasoningEffort: z.string().max(40).nullable().optional(),
};

/** App data: a client's own record on a Project. */
const appData = z.record(z.string(), z.unknown());

/** Where a new Project goes: a folder by path, or a new Managed folder. */
export const hubProjectCreateSchema = z
  .object({
    /** An absolute path on the Host, to a folder that exists. */
    path: z.string().min(1).max(4096).optional(),
    /** A Project kind (`chat` by default); its Managed folder is made. */
    kind: z.string().max(100).optional(),
    name: text.optional(),
    /** Seed files of a new Managed folder: a relative path and its text. */
    files: z.record(z.string(), z.string()).optional(),
    app: appData.optional(),
  })
  .refine((spec) => spec.path === undefined || spec.kind === undefined, {
    message: "Name a path or a kind, not both.",
  });

/** A worktree to create: a Project's repository, a new branch and its base. */
export const hubWorktreeCreateSchema = z.object({
  projectId: id,
  branchName: z.string().trim().min(1).max(250),
  baseRef: z.string().trim().max(250).nullable().optional(),
});

const project = z
  .object({ id: z.string(), name: z.string(), path: z.string() })
  .passthrough();
const chat = z
  .object({ id: z.string(), projectId: z.string(), title: z.string() })
  .passthrough();
const approval = z.object({
  chatId: z.string().nullable(),
  id: z.string(),
  input: z.unknown(),
  provider: z.string(),
  title: z.string().nullable(),
  toolName: z.string().nullable(),
});
const run = z.object({
  approvals: z.array(approval),
  chatId: z.string(),
  createdAt: z.string(),
  error: z.string().nullable(),
  projectId: z.string(),
  runId: z.string(),
  status: z.string(),
  text: z.string().nullable(),
  updatedAt: z.string(),
});
const runReceipt = z.object({
  chatId: z.string(),
  projectId: z.string(),
  runId: z.string(),
  status: z.string(),
});
const settingsRead = z
  .object({ initialized: z.boolean(), mcpServers: z.array(z.unknown()) })
  .passthrough();

/**
 * @param {Omit<HubOperation, "scope">} row
 * @returns {HubOperation}
 */
const operation = (row) => ({ ...row, scope: HOST_ROUTES[row.route].remote });

/** @type {readonly HubOperation[]} */
export const HUB_OPERATIONS = Object.freeze([
  operation({
    name: "host.describe",
    route: "hubDescribe",
    reach: "host",
    mcp: true,
    description:
      "Who this Host is (its id, protocol version and capabilities) and what the caller may do on it.",
    input: z.object({}).passthrough(),
    output: z
      .object({ grant: z.object({ scopes: z.array(z.string()) }) })
      .passthrough(),
    run: (hub, _input, { grant }) => hub.describe({ grant }),
  }),
  operation({
    name: "models.list",
    route: "hubModels",
    reach: "host",
    mcp: true,
    description:
      "Each AI Provider on this Host: whether it is enabled and ready to run, and the models it offers.",
    input: z.object({}).passthrough(),
    output: z.object({
      providers: z.array(
        z.object({
          enabled: z.boolean(),
          id: z.string(),
          models: z.array(z.string()),
          ready: z.boolean(),
          readyProblem: z.string().nullable(),
        }),
      ),
    }),
    run: (hub) => hub.listModels(),
  }),
  operation({
    name: "projects.list",
    route: "hubProjects",
    reach: "list",
    mcp: true,
    description:
      "The Projects on this Host. `kinds` keeps only those of the named kinds (`folder` for a folder the user picked).",
    input: z.object({ kinds: list.optional() }),
    output: z.object({ projects: z.array(project) }),
    run: (hub, input, { grant }) => hub.listProjects(input, { grant }),
  }),
  operation({
    name: "projects.get",
    route: "hubProject",
    reach: "project",
    mcp: true,
    description: "One Project by its id.",
    input: z.object({ projectId: id }),
    output: z.object({ project }),
    run: (hub, input) => hub.getProject(input),
  }),
  operation({
    name: "projects.create",
    route: "hubCreateProject",
    reach: "create",
    mcp: true,
    description:
      "Creates a Project: at an existing folder (`path`, absolute on the Host; the Project already there is returned), or in a new folder the Host makes for a `kind`, with optional seed `files`. The Host makes its id.",
    input: hubProjectCreateSchema,
    output: z.object({ created: z.boolean(), project }),
    run: (hub, input, { grant, origin }) =>
      hub.createProject(input, { grant, origin }),
  }),
  operation({
    name: "projects.update",
    route: "hubUpdateProject",
    reach: "project",
    mcp: true,
    description:
      "Renames a Project, or changes the model its new chats start on, or its app data.",
    input: z.object({
      projectId: id,
      name: text.optional(),
      model: modelChoice.model,
      modelSpeed: modelChoice.modelSpeed,
      provider: modelChoice.provider,
      reasoningEffort: modelChoice.reasoningEffort,
      app: appData.optional(),
    }),
    output: z.object({ project }),
    run: (hub, input, { origin }) => hub.updateProject(input, { origin }),
  }),
  operation({
    name: "projects.remove",
    route: "hubRemoveProject",
    reach: "project",
    mcp: false,
    description:
      "Removes a Project and its chats. A folder the Host made for it goes too; a folder the user picked stays.",
    input: z.object({ projectId: id }),
    output: z.object({ removed: z.boolean() }),
    run: (hub, input, { origin }) => hub.removeProject(input, { origin }),
  }),
  operation({
    name: "chats.list",
    route: "hubChats",
    reach: "list",
    mcp: true,
    description:
      "The chats on this Host, or in one Project. Archived chats only with `archived`.",
    input: z.object({ projectId: id.optional(), archived: flag.optional() }),
    output: z.object({ chats: z.array(chat) }),
    run: (hub, input, { grant }) => hub.listChats(input, { grant }),
  }),
  operation({
    name: "chats.get",
    route: "hubChat",
    reach: "chat",
    mcp: true,
    description:
      "A chat and a page of its transcript (newest last). `before` (a message id) pages back.",
    input: z.object({
      chatId: id,
      before: id.optional(),
      limit: z.coerce.number().int().min(1).max(200).optional(),
    }),
    output: z.object({
      chat,
      transcript: z.object({ messages: z.array(z.unknown()) }).passthrough(),
    }),
    run: (hub, input) => hub.getChat(input),
  }),
  operation({
    name: "chats.create",
    route: "hubCreateChat",
    reach: "project",
    mcp: true,
    description:
      "Creates a chat in a Project, on the model and permissions the Host settles unless named.",
    input: z.object({ projectId: id, title: text.optional(), ...modelChoice }),
    output: z.object({ chat }),
    run: (hub, input, { grant, origin }) =>
      hub.createChat(input, { grant, origin }),
  }),
  operation({
    name: "chats.remove",
    route: "hubRemoveChat",
    reach: "chat",
    mcp: false,
    description:
      "Removes a chat, its transcript and its checkpoints. A standalone chat's folder goes with its last chat.",
    input: z.object({ chatId: id }),
    output: z.object({ removed: z.boolean() }),
    run: (hub, input, { origin }) => hub.removeChat(input, { origin }),
  }),
  operation({
    name: "runs.start",
    route: "hubStartRun",
    reach: "start",
    mcp: true,
    status: 202,
    description:
      "Starts an agent run of `prompt`: in a chat (`chatId`), in a new chat of a Project (`projectId`), or in a new chat of a new Project (`project`: a folder `path` or a `kind`; a new standalone chat folder when none is named). Answers at once with the run's id; read it with runs.get. The same `requestId` again answers the run it started.",
    input: z
      .object({
        prompt: z.string().max(200_000).default(""),
        files: z
          .array(
            z.object({
              url: z.string().startsWith("data:").max(20_000_000),
              mediaType: z.string().min(1).max(200),
              filename: z.string().max(500).optional(),
            }),
          )
          .max(20)
          .optional(),
        chatId: id.optional(),
        projectId: id.optional(),
        project: hubProjectCreateSchema.optional(),
        requestId: z
          .string()
          .regex(
            /^[A-Za-z0-9._:-]{1,200}$/,
            "requestId: letters, digits, . _ : -",
          )
          .optional(),
        title: text.optional(),
        ...modelChoice,
      })
      .refine((input) => input.prompt.trim() || input.files?.length, {
        message: "A run needs a prompt or files.",
      })
      .refine(
        (input) =>
          [input.chatId, input.projectId, input.project].filter(
            (where) => where !== undefined,
          ).length <= 1,
        { message: "Name one of chatId, projectId or project." },
      ),
    output: runReceipt,
    run: (hub, input, { grant, origin }) =>
      hub.startRun(input, { grant, origin }),
  }),
  operation({
    name: "runs.get",
    route: "hubRun",
    reach: "run",
    mcp: true,
    description:
      "A run: its status (queued, running, waiting on an approval, finished, failed, stopped or interrupted), the text of its reply, and the approvals it waits on. With `wait` (seconds, up to 60) the answer comes once the run ends or waits, or when the time is up.",
    input: z.object({
      runId: id,
      wait: z.coerce.number().min(0).max(60).optional(),
    }),
    output: run,
    run: (hub, input, { signal }) => hub.getRun(input, { signal }),
  }),
  operation({
    name: "runs.stop",
    route: "hubStopRun",
    reach: "run",
    mcp: true,
    description: "Stops a run: a queued one never starts, a running one ends.",
    input: z.object({ runId: id }),
    output: run,
    run: (hub, input) => hub.stopRun(input),
  }),
  operation({
    name: "runs.events",
    route: "hubRunEvents",
    reach: "run",
    mcp: false,
    description:
      "A running run's events as they happen: the AI SDK UI message stream over server-sent events. Each response names its turn in `x-dream-turn-id`; send it back as `turnId` with `from`, the bytes already read, to resume that turn. 204 when its turn is not running.",
    input: z.object({
      runId: id,
      from: z.coerce.number().int().min(0).optional(),
      turnId: z.string().max(200).optional(),
    }),
    output: null,
    run: async (hub, input) =>
      (await hub.runEvents(input)) ?? new Response(null, { status: 204 }),
  }),
  operation({
    name: "approvals.list",
    route: "hubApprovals",
    reach: "list",
    mcp: true,
    description:
      "Tool approvals waiting for an answer, each with its id, chat, tool and input; one chat's with `chatId`.",
    input: z.object({ chatId: id.optional() }),
    output: z.object({ approvals: z.array(approval) }),
    run: (hub, input, { grant }) => hub.listApprovals(input, { grant }),
  }),
  operation({
    name: "approvals.answer",
    route: "hubAnswerApproval",
    reach: "approval",
    mcp: true,
    description:
      "Answers a tool approval by its id: `approved`, with an optional `reason`; `scope` session approves the tool for the rest of the session.",
    input: z.object({
      approvalId: id,
      approved: z.boolean(),
      reason: z.string().max(2000).nullable().optional(),
      scope: z.enum(["once", "session"]).optional(),
    }),
    output: z.object({ answered: z.boolean() }),
    run: (hub, input) => hub.answerApproval(input),
  }),
  operation({
    name: "worktrees.create",
    route: "hubCreateWorktree",
    reach: "project",
    mcp: true,
    description:
      "Creates a git worktree of a Project's repository on a new branch, from `baseRef` (the current branch by default), and its Project.",
    input: hubWorktreeCreateSchema,
    output: z.object({
      project,
      worktree: z
        .object({ branch: z.string(), path: z.string() })
        .passthrough(),
    }),
    run: (hub, input, { grant, origin }) =>
      hub.createWorktree(input, { grant, origin }),
  }),
  operation({
    name: "worktrees.finish",
    route: "hubFinishWorktree",
    reach: "project",
    mcp: true,
    description:
      "Finishes a worktree Project: merges its branch into its base (`merge`), removes the worktree and its Project (`remove`), or both; removal follows only a merge that went through.",
    input: z.object({
      projectId: id,
      merge: z.boolean().optional(),
      remove: z.boolean().optional(),
      deleteBranch: z.boolean().optional(),
      acknowledgeUncommitted: z.boolean().optional(),
      force: z.boolean().optional(),
      confirmedBranchHead: z.string().max(200).nullable().optional(),
    }),
    output: z.object({
      merge: z.unknown(),
      removal: z.unknown(),
      removed: z.boolean(),
    }),
    run: (hub, input, { grant, origin }) =>
      hub.finishWorktree(input, { grant, origin }),
  }),
  operation({
    name: "files.list",
    route: "hubFiles",
    reach: "project",
    mcp: true,
    description:
      "Files in a Project, by path relative to it; under `directory` when named.",
    input: z.object({
      projectId: id,
      directory: z.string().max(4096).optional(),
      maxResults: z.coerce.number().int().min(1).max(5000).optional(),
    }),
    output: z.object({ count: z.number(), files: z.array(z.unknown()) }),
    run: (hub, input, { signal }) => hub.listFiles(input, { signal }),
  }),
  operation({
    name: "files.read",
    route: "hubReadFile",
    reach: "project",
    mcp: true,
    description:
      "A text file in a Project, by its path relative to it; lines `startLine` to `endLine` when named.",
    input: z.object({
      projectId: id,
      path: z.string().min(1).max(4096),
      startLine: z.coerce.number().int().min(1).optional(),
      endLine: z.coerce.number().int().min(1).optional(),
    }),
    output: z.object({ content: z.string() }).passthrough(),
    run: (hub, input) => hub.readFile(input),
  }),
  operation({
    name: "files.write",
    route: "hubWriteFile",
    reach: "project",
    mcp: true,
    description:
      "Writes a text file in a Project, by its path relative to it, creating it and its folders when new. With `expectedContent`, only when the file on disk is that.",
    input: z.object({
      projectId: id,
      path: z.string().min(1).max(4096),
      content: z.string(),
      expectedContent: z.string().optional(),
    }),
    output: z.object({
      bytes: z.number(),
      created: z.boolean(),
      path: z.string(),
    }),
    run: (hub, input) => hub.writeFile(input),
  }),
  operation({
    name: "events.subscribe",
    route: "hubEvents",
    reach: "list",
    mcp: false,
    description:
      "Changes on this Host as server-sent events: Projects and chats changed, turns starting and ending, approvals asked. Resumes after `cursor` (or Last-Event-ID); a `reset` event means re-read what you show. `kinds` keeps only Projects of those kinds.",
    input: z.object({
      cursor: z.string().max(200).optional(),
      kinds: list.optional(),
    }),
    output: null,
    run: (_hub, input, { streamEvents }) => {
      // The stream is narrowed to the caller's reach (hub-routes.js).
      if (!streamEvents) throw new Error("Events are served over HTTP.");
      return streamEvents({
        cursor: input.cursor ?? null,
        kinds: input.kinds ?? null,
      });
    },
  }),
  operation({
    name: "settings.get",
    route: "hubSettings",
    reach: "host",
    mcp: true,
    description:
      "The Host's settings: run defaults, enabled models and MCP servers. Secret values only for a caller that may manage the Host.",
    input: z.object({}).passthrough(),
    output: settingsRead,
    run: (hub, _input, { mayManage }) =>
      hub.readSettings({ secrets: mayManage }),
  }),
  operation({
    name: "settings.update",
    route: "hubUpdateSettings",
    // Host settings, MCP servers included, apply to every Project's runs.
    reach: "every",
    mcp: false,
    description:
      "Changes the Host's settings named, and replaces its MCP servers when they are sent.",
    input: hostSettingsWriteSchema,
    output: settingsRead,
    run: (hub, input, { origin }) => hub.updateSettings(input, { origin }),
  }),
]);
