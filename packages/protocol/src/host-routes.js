// @ts-check
// The route table: every route a host serves over HTTP, by name, with its
// method, its path and who may call it from another device. A route's
// method and path are written here only. The host registers its handlers
// by these rows (packages/host/src/api/*-routes.js, through registerRoute), the
// remote listener's route policy reads each row's `remote`
// (host/auth/route-policy.js), and the renderer's route client builds its
// methods from the rows it calls (src/lib/api-client.ts). Handlers stay
// beside the routes that use them; request schemas are the Protocol's
// (schemas/) and response types too (types/). The Protocol lock
// (protocol-lock.json) holds all of them.
//
// A new route is a row here, its registration, and (when the renderer calls
// it as JSON) a route client row. packages/host/src/api/host-routes.test.js fails
// while the host registers a route this table does not list, or the table
// lists a route no listener registers.
//
// `remote` says what a paired device needs to call it on the remote
// listener:
//   view | operate | manage  that scope (@dream/protocol/scopes.js);
//   public                   nothing: it grants nothing without a secret,
//                            and only the remote listener serves it;
//   local                    never served remotely: only this machine's
//                            own clients, holding the launch token.
// `remoteViewActions`, on a route whose body names an `action`: the actions
// that need only `view` (the others need the route's own scope).
// `hub`: a route of the Hub API, under `/api/v1`: the HTTP binding of one
// Operation (api/hub/operations.js), for any app, where the other rows are
// Dream's own contract.
//
// Kept out, because they are not routes a host registers by name: the
// remote listener's static client files (client-assets.js, its not-found
// handler), each listener's `/*` and `/api/*` middleware, and the desktop
// edge's forwarding of every other `/api/*` path and the host socket to its
// host (desktop-host.js).

/**
 * @typedef {import("./scopes.js").Scope} Scope
 * @typedef {"GET" | "POST" | "PUT" | "DELETE" | "ALL"} HostRouteMethod
 * @typedef {{
 *   method: HostRouteMethod,
 *   path: string,
 *   remote: Scope | "public" | "local",
 *   remoteViewActions?: readonly string[],
 *   hub?: true,
 * }} HostRouteSpec
 */

export const HOST_ROUTES = Object.freeze(
  /** @satisfies {Record<string, HostRouteSpec>} */ ({
    // The host itself, for this machine
    /** A daemon's clean stop, for its local operator (`dream-host stop`). */
    hostShutdown: {
      method: "POST",
      path: "/api/host/shutdown",
      remote: "local",
    },
    /** Process id and platform: the descriptor is the remote's view of a host. */
    hostInfo: { method: "GET", path: "/api/host-info", remote: "local" },

    // Agent CLIs on this host, with run-scoped or launch credentials
    orchestrationMcp: {
      method: "ALL",
      path: "/api/mcp/orchestration",
      remote: "local",
    },
    /** Shared-url turns (Codex): the project is the calling turn's. */
    browserMcp: { method: "ALL", path: "/api/mcp/browser", remote: "local" },
    /** Project-url turns (OpenCode, ACP). */
    browserMcpProject: {
      method: "ALL",
      path: "/api/mcp/browser/:projectId",
      remote: "local",
    },

    // The desktop window's own browser: a browser tool call from an SSH
    // host's agent (the result is the tool's MCP content)
    callBrowserTool: {
      method: "POST",
      path: "/api/browser-tools/call",
      remote: "local",
    },

    // The desktop's forwarding to its SSH hosts (host-proxy-routes.js)
    hostProxy: { method: "ALL", path: "/api/hosts/:hostId/*", remote: "local" },
    hostProxySocket: {
      method: "GET",
      path: "/api/hosts/:hostId/host-socket",
      remote: "local",
    },

    // Host catalog (projects, chats, transcripts)
    catalog: { method: "POST", path: "/api/catalog", remote: "view" },
    catalogSearch: {
      method: "POST",
      path: "/api/catalog/search",
      remote: "view",
    },
    catalogTranscript: {
      method: "POST",
      path: "/api/catalog/transcript",
      remote: "view",
    },
    catalogTranscriptPage: {
      method: "POST",
      path: "/api/catalog/transcript/page",
      remote: "view",
    },
    catalogChanges: {
      method: "POST",
      path: "/api/catalog/changes",
      remote: "operate",
    },
    saveCatalogTranscript: {
      method: "PUT",
      path: "/api/catalog/transcript",
      remote: "operate",
    },

    // Chats, runs and approvals
    /** A running turn's stream, for a client that reconnects. */
    chatStream: {
      method: "GET",
      path: "/api/chat/:chatId/stream",
      remote: "view",
    },
    chatQueue: { method: "POST", path: "/api/chat/queue", remote: "view" },
    /** An Agent turn, streamed (the AI SDK's chat transport). */
    chatTurn: { method: "POST", path: "/api/chat", remote: "operate" },
    submitChat: { method: "POST", path: "/api/chat/submit", remote: "operate" },
    controlChatQueue: {
      method: "POST",
      path: "/api/chat/queue/control",
      remote: "operate",
    },
    /** Stops the chat's running turn (dropping the request does not). */
    stopChatTurn: { method: "POST", path: "/api/chat/stop", remote: "operate" },
    chatTitle: { method: "POST", path: "/api/chat-title", remote: "operate" },
    toolApprovalResponse: {
      method: "POST",
      path: "/api/tool-approval-response",
      remote: "operate",
    },

    // Host settings: the run defaults and MCP servers every client shares.
    // Secret values are answered only to a caller that may manage the host.
    hostSettings: {
      method: "POST",
      path: "/api/host-settings/get",
      remote: "view",
    },
    updateHostSettings: {
      method: "POST",
      path: "/api/host-settings",
      remote: "manage",
    },
    /** A client's own settings, taken only by a host that has none. */
    importHostSettings: {
      method: "POST",
      path: "/api/host-settings/import",
      remote: "manage",
    },

    // The Hub API (api/hub/operations.js): one row per Operation
    hubDescribe: {
      method: "GET",
      path: "/api/v1/host",
      remote: "view",
      hub: true,
    },
    hubModels: {
      method: "GET",
      path: "/api/v1/models",
      remote: "view",
      hub: true,
    },
    hubProjects: {
      method: "GET",
      path: "/api/v1/projects",
      remote: "view",
      hub: true,
    },
    hubCreateProject: {
      method: "POST",
      path: "/api/v1/projects",
      remote: "operate",
      hub: true,
    },
    hubProject: {
      method: "GET",
      path: "/api/v1/projects/:projectId",
      remote: "view",
      hub: true,
    },
    hubUpdateProject: {
      method: "POST",
      path: "/api/v1/projects/:projectId",
      remote: "operate",
      hub: true,
    },
    hubRemoveProject: {
      method: "DELETE",
      path: "/api/v1/projects/:projectId",
      remote: "operate",
      hub: true,
    },
    hubFiles: {
      method: "GET",
      path: "/api/v1/projects/:projectId/files",
      remote: "view",
      hub: true,
    },
    hubReadFile: {
      method: "GET",
      path: "/api/v1/projects/:projectId/file",
      remote: "view",
      hub: true,
    },
    hubWriteFile: {
      method: "PUT",
      path: "/api/v1/projects/:projectId/file",
      remote: "operate",
      hub: true,
    },
    hubChats: {
      method: "GET",
      path: "/api/v1/chats",
      remote: "view",
      hub: true,
    },
    hubCreateChat: {
      method: "POST",
      path: "/api/v1/chats",
      remote: "operate",
      hub: true,
    },
    hubChat: {
      method: "GET",
      path: "/api/v1/chats/:chatId",
      remote: "view",
      hub: true,
    },
    hubRemoveChat: {
      method: "DELETE",
      path: "/api/v1/chats/:chatId",
      remote: "operate",
      hub: true,
    },
    hubStartRun: {
      method: "POST",
      path: "/api/v1/runs",
      remote: "operate",
      hub: true,
    },
    hubRun: {
      method: "GET",
      path: "/api/v1/runs/:runId",
      remote: "view",
      hub: true,
    },
    hubStopRun: {
      method: "POST",
      path: "/api/v1/runs/:runId/stop",
      remote: "operate",
      hub: true,
    },
    hubRunEvents: {
      method: "GET",
      path: "/api/v1/runs/:runId/events",
      remote: "view",
      hub: true,
    },
    hubApprovals: {
      method: "GET",
      path: "/api/v1/approvals",
      remote: "view",
      hub: true,
    },
    hubAnswerApproval: {
      method: "POST",
      path: "/api/v1/approvals/:approvalId",
      remote: "operate",
      hub: true,
    },
    hubCreateWorktree: {
      method: "POST",
      path: "/api/v1/worktrees",
      remote: "operate",
      hub: true,
    },
    hubFinishWorktree: {
      method: "POST",
      path: "/api/v1/worktrees/:projectId/finish",
      remote: "operate",
      hub: true,
    },
    hubEvents: {
      method: "GET",
      path: "/api/v1/events",
      remote: "view",
      hub: true,
    },
    // The Hub API's MCP binding (api/hub/hub-mcp.js): every Operation
    // offered over MCP, as tools, for the caller's Grant. Stateless: a GET,
    // which would open a stream, is answered 405.
    hubMcp: {
      method: "POST",
      path: "/api/v1/mcp",
      remote: "view",
      hub: true,
    },
    hubMcpStream: {
      method: "GET",
      path: "/api/v1/mcp",
      remote: "view",
      hub: true,
    },
    hubSettings: {
      method: "GET",
      path: "/api/v1/settings",
      remote: "view",
      hub: true,
    },
    hubUpdateSettings: {
      method: "POST",
      path: "/api/v1/settings",
      remote: "manage",
      hub: true,
    },

    // Bots
    listBots: { method: "POST", path: "/api/bots/list", remote: "view" },
    createBot: { method: "POST", path: "/api/bots", remote: "operate" },
    updateBot: { method: "POST", path: "/api/bots/update", remote: "operate" },
    removeBot: { method: "POST", path: "/api/bots/remove", remote: "operate" },
    /** A Bot's instructions, as its `AGENTS.md` holds them. */
    botInstructions: {
      method: "POST",
      path: "/api/bots/instructions",
      remote: "view",
    },
    /** A Bot's schedules. */
    listBotSchedules: {
      method: "POST",
      path: "/api/bots/schedules/list",
      remote: "view",
    },
    createBotSchedule: {
      method: "POST",
      path: "/api/bots/schedules",
      remote: "operate",
    },
    updateBotSchedule: {
      method: "POST",
      path: "/api/bots/schedules/update",
      remote: "operate",
    },
    removeBotSchedule: {
      method: "POST",
      path: "/api/bots/schedules/remove",
      remote: "operate",
    },
    /** Runs a schedule now, outside its times. */
    runBotSchedule: {
      method: "POST",
      path: "/api/bots/schedules/run",
      remote: "operate",
    },
    /** How many schedules on the host will run, and the earliest next time. */
    botScheduleSummary: {
      method: "POST",
      path: "/api/bots/schedules/summary",
      remote: "view",
    },
    /** A Bot's runs, newest first. */
    listBotRuns: { method: "POST", path: "/api/bots/runs", remote: "view" },
    /** Keeps a Bot run however many come after it, or lets it go. */
    pinBotRun: {
      method: "POST",
      path: "/api/bots/runs/pin",
      remote: "operate",
    },
    /** A Bot's notifications, newest first. */
    listBotNotifications: {
      method: "POST",
      path: "/api/bots/notifications/list",
      remote: "view",
    },
    /** How many unread notifications each Bot on the host has. */
    botNotificationSummary: {
      method: "POST",
      path: "/api/bots/notifications/summary",
      remote: "view",
    },
    /** Marks a Bot's notifications read, for every client. */
    readBotNotifications: {
      method: "POST",
      path: "/api/bots/notifications/read",
      remote: "operate",
    },
    /** Claims the notifications no client has shown yet, to show them. */
    deliverBotNotifications: {
      method: "POST",
      path: "/api/bots/notifications/deliver",
      remote: "operate",
    },

    // Files
    /** A host's folders, for picking a project folder on it. */
    hostDirectories: {
      method: "POST",
      path: "/api/host-directories",
      remote: "operate",
    },
    /** The folder of a new standalone chat, created on its host. */
    createChatFolder: {
      method: "POST",
      path: "/api/chat-folders",
      remote: "operate",
    },
    /**
     * Turns a standalone chat into a Project: moves its chat folder to a
     * folder the user names and re-points the Project there.
     */
    convertChatFolder: {
      method: "POST",
      path: "/api/chat-folders/convert",
      remote: "operate",
    },
    /**
     * The Managed folder of a new Project of a client's kind, created on its
     * host under that kind's root, with optional seed files.
     */
    createKindFolder: {
      method: "POST",
      path: "/api/project-folders",
      remote: "operate",
    },
    projectDirectory: {
      method: "POST",
      path: "/api/project-directory",
      remote: "view",
    },
    projectFiles: {
      method: "POST",
      path: "/api/project-files",
      remote: "view",
    },
    readProjectFile: {
      method: "POST",
      path: "/api/project-file",
      remote: "view",
    },
    /** A project file's bytes (the query names it). */
    projectFileRaw: {
      method: "GET",
      path: "/api/project-file-raw",
      remote: "view",
    },
    searchProjectFiles: {
      method: "POST",
      path: "/api/project-search",
      remote: "view",
    },
    projectIcon: { method: "POST", path: "/api/project-icon", remote: "view" },
    writeProjectFile: {
      method: "PUT",
      path: "/api/project-file",
      remote: "operate",
    },

    // Git
    gitStatus: {
      method: "POST",
      path: "/api/project-git-status",
      remote: "view",
    },
    gitBranches: {
      method: "POST",
      path: "/api/project-git-branches",
      remote: "view",
    },
    gitBranchDeletePreview: {
      method: "POST",
      path: "/api/project-git-branch-delete-preview",
      remote: "view",
    },
    gitWorktrees: {
      method: "POST",
      path: "/api/project-git-worktrees",
      remote: "view",
    },
    gitRemoteUrl: {
      method: "POST",
      path: "/api/project-git-remote-url",
      remote: "view",
    },
    gitPushPreview: {
      method: "POST",
      path: "/api/project-git-push-preview",
      remote: "view",
    },
    gitLog: { method: "POST", path: "/api/project-git-log", remote: "view" },
    gitPullRequestDetails: {
      method: "POST",
      path: "/api/project-git-pull-request-details",
      remote: "view",
    },
    gitWorktreeCompare: {
      method: "POST",
      path: "/api/project-git-worktree-compare",
      remote: "view",
    },
    gitWorktreeCompareDiff: {
      method: "POST",
      path: "/api/project-git-worktree-compare-diff",
      remote: "view",
    },
    gitDiff: { method: "POST", path: "/api/project-git-diff", remote: "view" },
    /** A file's bytes as committed at HEAD (the query names it). */
    gitFileAtHeadRaw: {
      method: "GET",
      path: "/api/project-git-file-at-head-raw",
      remote: "view",
    },
    gitCheckout: {
      method: "POST",
      path: "/api/project-git-checkout",
      remote: "operate",
    },
    gitBranchDelete: {
      method: "POST",
      path: "/api/project-git-branch-delete",
      remote: "operate",
    },
    gitWorktreeCreate: {
      method: "POST",
      path: "/api/project-git-worktree-create",
      remote: "operate",
    },
    gitCommit: {
      method: "POST",
      path: "/api/project-git-commit",
      remote: "operate",
    },
    gitCommitMessage: {
      method: "POST",
      path: "/api/project-git-commit-message",
      remote: "operate",
    },
    gitPush: {
      method: "POST",
      path: "/api/project-git-push",
      remote: "operate",
    },
    gitFetch: {
      method: "POST",
      path: "/api/project-git-fetch",
      remote: "operate",
    },
    gitPull: {
      method: "POST",
      path: "/api/project-git-pull",
      remote: "operate",
    },
    gitCreatePullRequest: {
      method: "POST",
      path: "/api/project-git-create-pr",
      remote: "operate",
    },
    gitWorktreeMerge: {
      method: "POST",
      path: "/api/project-git-worktree-merge",
      remote: "operate",
    },
    gitWorktreeCleanup: {
      method: "POST",
      path: "/api/project-git-worktree-cleanup",
      remote: "operate",
    },
    gitRevertFile: {
      method: "POST",
      path: "/api/project-git-revert-file",
      remote: "operate",
    },
    gitRevertAll: {
      method: "POST",
      path: "/api/project-git-revert-all",
      remote: "operate",
    },
    /**
     * One route for every GitHub pull request action; the actions that only
     * read need `view`.
     */
    codePullRequests: {
      method: "POST",
      path: "/api/code-pull-requests",
      remote: "operate",
      remoteViewActions: [
        "comments",
        "context",
        "detail",
        "files",
        "list",
        "mergeInfo",
        "reviews",
        "threads",
      ],
    },

    // Checkpoints
    checkpointChanges: {
      method: "POST",
      path: "/api/checkpoint-changes",
      remote: "view",
    },
    checkpointDiff: {
      method: "POST",
      path: "/api/checkpoint-diff",
      remote: "view",
    },
    checkpointRestore: {
      method: "POST",
      path: "/api/checkpoint-restore",
      remote: "operate",
    },
    checkpointDeleteChats: {
      method: "POST",
      path: "/api/checkpoint-delete-chats",
      remote: "operate",
    },

    // Terminals (their output and input travel on the host socket)
    terminalShells: {
      method: "POST",
      path: "/api/terminal-shells",
      remote: "view",
    },
    terminalDiagnostics: {
      method: "POST",
      path: "/api/terminal-diagnostics",
      remote: "view",
    },
    terminalStart: {
      method: "POST",
      path: "/api/terminal-start",
      remote: "operate",
    },
    terminalStop: {
      method: "POST",
      path: "/api/terminal-stop",
      remote: "operate",
    },
    terminalStopAll: {
      method: "POST",
      path: "/api/terminal-stop-all",
      remote: "operate",
    },

    // Providers, skills and MCP servers
    providerModels: {
      method: "POST",
      path: "/api/provider-models",
      remote: "view",
    },
    providerUsageLimits: {
      method: "POST",
      path: "/api/provider-usage-limits",
      remote: "view",
    },
    cliUpdates: { method: "POST", path: "/api/cli-updates", remote: "view" },
    skills: { method: "POST", path: "/api/skills", remote: "view" },
    commands: { method: "POST", path: "/api/commands", remote: "view" },
    readSkill: { method: "POST", path: "/api/skills/read", remote: "view" },
    cliUpgrade: { method: "POST", path: "/api/cli-upgrade", remote: "manage" },
    createSkill: {
      method: "POST",
      path: "/api/skills/create",
      remote: "manage",
    },
    setSkillEnabled: {
      method: "POST",
      path: "/api/skills/set-enabled",
      remote: "manage",
    },
    claudeSkillLinks: {
      method: "POST",
      path: "/api/skills/claude-links",
      remote: "view",
    },
    setClaudeSkillLinks: {
      method: "POST",
      path: "/api/skills/claude-links/set",
      remote: "manage",
    },
    mcpImportCandidates: {
      method: "POST",
      path: "/api/mcp-servers/import-candidates",
      remote: "manage",
    },

    // The host socket (live traffic: terminals, catalog events). The ticket
    // is bound to whoever asked for it, and each channel message is checked
    // by the route policy's socketMessageScope.
    hostSocketTicket: {
      method: "POST",
      path: "/api/host-socket-ticket",
      remote: "view",
    },
    hostSocket: { method: "GET", path: "/api/host-socket", remote: "view" },

    // Pairing (remote-access-routes.js): anyone may ask, it grants nothing
    // without a secret
    remoteProof: {
      method: "POST",
      path: "/api/remote/proof",
      remote: "public",
    },
    remoteDescriptor: {
      method: "GET",
      path: "/api/remote/descriptor",
      remote: "public",
    },
    remotePairCode: {
      method: "POST",
      path: "/api/remote/pair/code",
      remote: "public",
    },

    // Device sessions. Each checks the caller's own scope too: a device may
    // end its own session, a manager any.
    remoteSession: {
      method: "GET",
      path: "/api/remote/session",
      remote: "view",
    },
    remoteSessionRenew: {
      method: "POST",
      path: "/api/remote/session/renew",
      remote: "view",
    },
    remoteSessionEnd: {
      method: "POST",
      path: "/api/remote/session/end",
      remote: "view",
    },
    remotePairingCreate: {
      method: "POST",
      path: "/api/remote/pairings",
      remote: "manage",
    },
    remoteSessions: {
      method: "POST",
      path: "/api/remote/sessions",
      remote: "manage",
    },
    remoteSessionRevoke: {
      method: "POST",
      path: "/api/remote/sessions/revoke",
      remote: "manage",
    },
    appTokens: {
      method: "POST",
      path: "/api/remote/app-tokens",
      remote: "manage",
    },
    appTokenCreate: {
      method: "POST",
      path: "/api/remote/app-tokens/create",
      remote: "manage",
    },
    appTokenRevoke: {
      method: "POST",
      path: "/api/remote/app-tokens/revoke",
      remote: "manage",
    },

    // Remote access: a device with `manage` may read it; changing it is this
    // machine's own business, for its local operator.
    remoteAccess: {
      method: "POST",
      path: "/api/remote/access",
      remote: "manage",
    },
    remoteAccessEnable: {
      method: "POST",
      path: "/api/remote/access/enable",
      remote: "local",
    },
    remoteAccessDisable: {
      method: "POST",
      path: "/api/remote/access/disable",
      remote: "local",
    },
    remoteAccessCheck: {
      method: "POST",
      path: "/api/remote/access/check",
      remote: "local",
    },
  }),
);

/** @typedef {keyof typeof HOST_ROUTES} HostRouteName */

/**
 * `route`'s path with each `:name` segment replaced by `params[name]`,
 * URI-encoded: `routePath(HOST_ROUTES.chatStream, { chatId })`.
 * @param {{ path: string }} route
 * @param {Record<string, string>} params
 * @returns {string}
 */
export const routePath = (route, params) =>
  route.path
    .split("/")
    .map((part) => {
      if (!part.startsWith(":")) return part;
      const value = params[part.slice(1)];
      if (value === undefined) {
        throw new Error(`No ${part.slice(1)} for ${route.path}.`);
      }
      return encodeURIComponent(value);
    })
    .join("/");
