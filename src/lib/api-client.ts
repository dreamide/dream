/**
 * The route client: the renderer's one way to call the main process's JSON
 * routes (packages/host/src/api/*-routes.js).
 *
 * One method per route. Its method and path are its row in the route table
 * (@dream/protocol/host-routes.js), which the host registers its handlers by.
 * Each request type is inferred from the zod schema the server validates
 * with, so the contract is written once, in the schema. The response
 * types are the Protocol's (@dream/protocol/types/), which the Protocol lock
 * holds as they are.
 *
 * Two transports sit behind the same interface:
 * - `httpTransport` sends JSON to the local API server. It owns the session
 *   header, the JSON encoding and turning an error response into an
 *   `ApiError` whose message is the server's plain-text reason.
 * - `createFakeApiClient` (api-client-fake.ts) answers from in-memory
 *   handlers, so store and panel tests exercise their own logic rather than
 *   the wire format.
 *
 * Callers that want a client other than the app's pass one in (store action
 * creators take `api`); everything else uses `apiClient`.
 */

import {
  HOST_ROUTES,
  type HostRouteName,
} from "@dream/protocol/host-routes.js";
import type {
  hubProjectCreateSchema,
  hubWorktreeCreateSchema,
} from "@dream/protocol/hub-operations.js";
import type {
  botCreateRequestSchema,
  botIdOfRequestSchema,
  botIdRequestSchema,
  botNotificationsDeliverRequestSchema,
  botNotificationsReadRequestSchema,
  botRunPinRequestSchema,
  botScheduleCreateRequestSchema,
  botScheduleUpdateRequestSchema,
  botUpdateRequestSchema,
} from "@dream/protocol/schemas/bots.js";
import type { browserToolCallRequestSchema } from "@dream/protocol/schemas/browser-tool-call.js";
import type {
  catalogChangesRequestSchema,
  catalogListRequestSchema,
  catalogSearchRequestSchema,
  catalogTranscriptPageSchema,
  catalogTranscriptRequestSchema,
  catalogTranscriptSaveRequestSchema,
} from "@dream/protocol/schemas/catalog.js";
import type {
  chatQueueControlSchema,
  chatQueueRequestSchema,
  chatStopRequestSchema,
  chatSubmitRequestSchema,
} from "@dream/protocol/schemas/chat.js";
import type {
  chatFolderConvertRequestSchema,
  chatFolderCreateRequestSchema,
} from "@dream/protocol/schemas/chat-folders.js";
import type {
  checkpointChangesRequestSchema,
  checkpointDiffRequestSchema,
  checkpointRestoreRequestSchema,
} from "@dream/protocol/schemas/checkpoints.js";
import type { codePullRequestRequestSchema } from "@dream/protocol/schemas/code-pull-request.js";
import type { commandsRequestSchema } from "@dream/protocol/schemas/commands.js";
import type { hostDirectoriesRequestSchema } from "@dream/protocol/schemas/host-directories.js";
import type { hostSettingsWriteSchema } from "@dream/protocol/schemas/host-settings.js";
import type { hostSocketTicketRequestSchema } from "@dream/protocol/schemas/host-socket.js";
import type { mcpImportCandidatesRequestSchema } from "@dream/protocol/schemas/mcp-servers.js";
import type {
  projectDirectoryRequestSchema,
  projectFileRequestSchema,
  projectFilesRequestSchema,
  projectFileWriteRequestSchema,
  projectGitBranchDeletePreviewRequestSchema,
  projectGitBranchDeleteRequestSchema,
  projectGitBranchesRequestSchema,
  projectGitCheckoutRequestSchema,
  projectGitCommitMessageRequestSchema,
  projectGitCommitRequestSchema,
  projectGitCreatePullRequestSchema,
  projectGitCreateWorktreeRequestSchema,
  projectGitDiffRequestSchema,
  projectGitFetchRequestSchema,
  projectGitLogRequestSchema,
  projectGitPullRequestDetailsRequestSchema,
  projectGitPullRequestSchema,
  projectGitPushPreviewRequestSchema,
  projectGitPushRequestSchema,
  projectGitRemoteUrlRequestSchema,
  projectGitRevertAllRequestSchema,
  projectGitRevertFileRequestSchema,
  projectGitStatusRequestSchema,
  projectGitWorktreeCleanupRequestSchema,
  projectGitWorktreeCompareDiffRequestSchema,
  projectGitWorktreeCompareRequestSchema,
  projectGitWorktreeMergeRequestSchema,
  projectGitWorktreesRequestSchema,
  projectIconRequestSchema,
  projectSearchRequestSchema,
} from "@dream/protocol/schemas/project-git.js";
import type {
  cliUpdatesRequestSchema,
  cliUpgradeRequestSchema,
  providerModelsRequestSchema,
  providerUsageLimitsRequestSchema,
} from "@dream/protocol/schemas/providers.js";
import type {
  appTokenCreateRequestSchema,
  appTokenRevokeRequestSchema,
  remoteAccessEnableSchema,
  remotePairingCreateRequestSchema,
  remoteSessionRevokeRequestSchema,
} from "@dream/protocol/schemas/remote-access.js";
import type {
  claudeSkillLinksRequestSchema,
  createSkillRequestSchema,
  readSkillRequestSchema,
  setClaudeSkillLinksRequestSchema,
  setSkillEnabledRequestSchema,
  skillsRequestSchema,
} from "@dream/protocol/schemas/skills.js";
import type {
  terminalEmptyRequestSchema,
  terminalStartRequestSchema,
  terminalStopRequestSchema,
} from "@dream/protocol/schemas/terminals.js";
import type { toolApprovalResponseSchema } from "@dream/protocol/schemas/tool-approvals.js";
import type { RouteResponses } from "@dream/protocol/types/routes.js";
import type { FileDiffMetadata } from "@pierre/diffs/react";
import type { UIMessage } from "ai";
import type { z } from "zod";
import { hostFetch } from "./connections/host-endpoint";
import { resolveRequestHost } from "./host-routing";

// ── Routes ──────────────────────────────────────────────────────────────

type Input<Schema extends z.ZodType> = z.input<Schema>;

/** What each route answers (the Protocol's), with this client's libraries. */
type Responses = RouteResponses<UIMessage, FileDiffMetadata>;

/** A route: its method and path, and (types only) its request and response. */
export interface ApiRoute<Request, Response> {
  method: "POST" | "PUT";
  path: string;
  /** Never set; carries the types. */
  readonly types?: { request: Request; response: Response };
}

/** The route table's rows a JSON body is sent to. */
type JsonRouteName = {
  [Name in HostRouteName]: (typeof HOST_ROUTES)[Name]["method"] extends
    | "POST"
    | "PUT"
    ? Name
    : never;
}[HostRouteName];

/** The route table's row `name`, with its request and response types. */
const route = <Request, Response>(
  name: JsonRouteName,
): ApiRoute<Request, Response> => {
  const { method, path } = HOST_ROUTES[name];
  return { method, path };
};

/**
 * Every JSON route the renderer calls: each key is the client's method name
 * and the route table's row (@dream/protocol/host-routes.js) it calls, which
 * gives its method and path.
 */
export const API_ROUTES = {
  // Project files
  projectDirectory: route<
    Input<typeof projectDirectoryRequestSchema>,
    Responses["projectDirectory"]
  >("projectDirectory"),
  projectFiles: route<
    Input<typeof projectFilesRequestSchema>,
    Responses["projectFiles"]
  >("projectFiles"),
  readProjectFile: route<
    Input<typeof projectFileRequestSchema>,
    Responses["readProjectFile"]
  >("readProjectFile"),
  writeProjectFile: route<
    Input<typeof projectFileWriteRequestSchema>,
    Responses["writeProjectFile"]
  >("writeProjectFile"),
  searchProjectFiles: route<
    Input<typeof projectSearchRequestSchema>,
    Responses["searchProjectFiles"]
  >("searchProjectFiles"),
  projectIcon: route<
    Input<typeof projectIconRequestSchema>,
    Responses["projectIcon"]
  >("projectIcon"),

  // Git
  gitStatus: route<
    Input<typeof projectGitStatusRequestSchema>,
    Responses["gitStatus"]
  >("gitStatus"),
  gitBranches: route<
    Input<typeof projectGitBranchesRequestSchema>,
    Responses["gitBranches"]
  >("gitBranches"),
  gitCheckout: route<
    Input<typeof projectGitCheckoutRequestSchema>,
    Responses["gitCheckout"]
  >("gitCheckout"),
  gitBranchDeletePreview: route<
    Input<typeof projectGitBranchDeletePreviewRequestSchema>,
    Responses["gitBranchDeletePreview"]
  >("gitBranchDeletePreview"),
  gitBranchDelete: route<
    Input<typeof projectGitBranchDeleteRequestSchema>,
    Responses["gitBranchDelete"]
  >("gitBranchDelete"),
  gitDiff: route<
    Input<typeof projectGitDiffRequestSchema>,
    Responses["gitDiff"]
  >("gitDiff"),
  gitRevertFile: route<
    Input<typeof projectGitRevertFileRequestSchema>,
    Responses["gitRevertFile"]
  >("gitRevertFile"),
  gitRevertAll: route<
    Input<typeof projectGitRevertAllRequestSchema>,
    Responses["gitRevertAll"]
  >("gitRevertAll"),
  gitCommit: route<
    Input<typeof projectGitCommitRequestSchema>,
    Responses["gitCommit"]
  >("gitCommit"),
  gitCommitMessage: route<
    Input<typeof projectGitCommitMessageRequestSchema>,
    Responses["gitCommitMessage"]
  >("gitCommitMessage"),
  gitPush: route<
    Input<typeof projectGitPushRequestSchema>,
    Responses["gitPush"]
  >("gitPush"),
  gitPushPreview: route<
    Input<typeof projectGitPushPreviewRequestSchema>,
    Responses["gitPushPreview"]
  >("gitPushPreview"),
  gitFetch: route<
    Input<typeof projectGitFetchRequestSchema>,
    Responses["gitFetch"]
  >("gitFetch"),
  gitPull: route<
    Input<typeof projectGitPullRequestSchema>,
    Responses["gitPull"]
  >("gitPull"),
  gitRemoteUrl: route<
    Input<typeof projectGitRemoteUrlRequestSchema>,
    Responses["gitRemoteUrl"]
  >("gitRemoteUrl"),
  gitLog: route<Input<typeof projectGitLogRequestSchema>, Responses["gitLog"]>(
    "gitLog",
  ),
  gitCreatePullRequest: route<
    Input<typeof projectGitCreatePullRequestSchema>,
    Responses["gitCreatePullRequest"]
  >("gitCreatePullRequest"),
  gitPullRequestDetails: route<
    Input<typeof projectGitPullRequestDetailsRequestSchema>,
    Responses["gitPullRequestDetails"]
  >("gitPullRequestDetails"),

  // Worktrees
  gitWorktrees: route<
    Input<typeof projectGitWorktreesRequestSchema>,
    Responses["gitWorktrees"]
  >("gitWorktrees"),
  gitWorktreeCreate: route<
    Input<typeof projectGitCreateWorktreeRequestSchema>,
    Responses["gitWorktreeCreate"]
  >("gitWorktreeCreate"),
  gitWorktreeCompare: route<
    Input<typeof projectGitWorktreeCompareRequestSchema>,
    Responses["gitWorktreeCompare"]
  >("gitWorktreeCompare"),
  gitWorktreeCompareDiff: route<
    Input<typeof projectGitWorktreeCompareDiffRequestSchema>,
    Responses["gitWorktreeCompareDiff"]
  >("gitWorktreeCompareDiff"),
  gitWorktreeMerge: route<
    Input<typeof projectGitWorktreeMergeRequestSchema>,
    Responses["gitWorktreeMerge"]
  >("gitWorktreeMerge"),
  gitWorktreeCleanup: route<
    Input<typeof projectGitWorktreeCleanupRequestSchema>,
    Responses["gitWorktreeCleanup"]
  >("gitWorktreeCleanup"),

  // Checkpoints
  checkpointChanges: route<
    Input<typeof checkpointChangesRequestSchema>,
    Responses["checkpointChanges"]
  >("checkpointChanges"),
  checkpointDiff: route<
    Input<typeof checkpointDiffRequestSchema>,
    Responses["checkpointDiff"]
  >("checkpointDiff"),
  checkpointRestore: route<
    Input<typeof checkpointRestoreRequestSchema>,
    Responses["checkpointRestore"]
  >("checkpointRestore"),

  // Providers
  providerModels: route<
    NonNullable<Input<typeof providerModelsRequestSchema>>,
    Responses["providerModels"]
  >("providerModels"),
  providerUsageLimits: route<
    Input<typeof providerUsageLimitsRequestSchema>,
    Responses["providerUsageLimits"]
  >("providerUsageLimits"),
  cliUpdates: route<
    Input<typeof cliUpdatesRequestSchema>,
    Responses["cliUpdates"]
  >("cliUpdates"),
  cliUpgrade: route<
    Input<typeof cliUpgradeRequestSchema>,
    Responses["cliUpgrade"]
  >("cliUpgrade"),

  // Skills and Agent commands
  skills: route<Input<typeof skillsRequestSchema>, Responses["skills"]>(
    "skills",
  ),
  commands: route<Input<typeof commandsRequestSchema>, Responses["commands"]>(
    "commands",
  ),
  readSkill: route<
    Input<typeof readSkillRequestSchema>,
    Responses["readSkill"]
  >("readSkill"),
  createSkill: route<
    Input<typeof createSkillRequestSchema>,
    Responses["createSkill"]
  >("createSkill"),
  setSkillEnabled: route<
    Input<typeof setSkillEnabledRequestSchema>,
    Responses["setSkillEnabled"]
  >("setSkillEnabled"),
  claudeSkillLinks: route<
    Input<typeof claudeSkillLinksRequestSchema>,
    Responses["claudeSkillLinks"]
  >("claudeSkillLinks"),
  setClaudeSkillLinks: route<
    Input<typeof setClaudeSkillLinksRequestSchema>,
    Responses["setClaudeSkillLinks"]
  >("setClaudeSkillLinks"),

  // Chat
  /** Stops the chat's running turn (dropping the request does not). */
  stopChatTurn: route<
    Input<typeof chatStopRequestSchema>,
    Responses["stopChatTurn"]
  >("stopChatTurn"),
  toolApprovalResponse: route<
    Input<typeof toolApprovalResponseSchema>,
    Responses["toolApprovalResponse"]
  >("toolApprovalResponse"),

  // The host catalog (projects, chats, transcripts)
  submitChat: route<
    Input<typeof chatSubmitRequestSchema>,
    Responses["submitChat"]
  >("submitChat"),
  chatQueue: route<
    Input<typeof chatQueueRequestSchema>,
    Responses["chatQueue"]
  >("chatQueue"),
  controlChatQueue: route<
    Input<typeof chatQueueControlSchema>,
    Responses["controlChatQueue"]
  >("controlChatQueue"),
  catalog: route<Input<typeof catalogListRequestSchema>, Responses["catalog"]>(
    "catalog",
  ),
  catalogChanges: route<
    Input<typeof catalogChangesRequestSchema>,
    Responses["catalogChanges"]
  >("catalogChanges"),
  catalogTranscript: route<
    Input<typeof catalogTranscriptRequestSchema>,
    Responses["catalogTranscript"]
  >("catalogTranscript"),
  catalogTranscriptPage: route<
    Input<typeof catalogTranscriptPageSchema>,
    Responses["catalogTranscriptPage"]
  >("catalogTranscriptPage"),
  catalogSearch: route<
    Input<typeof catalogSearchRequestSchema>,
    Responses["catalogSearch"]
  >("catalogSearch"),
  saveCatalogTranscript: route<
    Input<typeof catalogTranscriptSaveRequestSchema>,
    Responses["saveCatalogTranscript"]
  >("saveCatalogTranscript"),

  // A browser tool call from an SSH host's agent, run on this window's
  // browser (the local host's API; the result is the tool's MCP content)
  callBrowserTool: route<
    Input<typeof browserToolCallRequestSchema>,
    Responses["callBrowserTool"]
  >("callBrowserTool"),

  // A host's folders, for picking a project folder on it
  hostDirectories: route<
    Input<typeof hostDirectoriesRequestSchema>,
    Responses["hostDirectories"]
  >("hostDirectories"),

  // A host's own settings: run defaults and MCP servers every client shares.
  hostSettings: route<Record<string, never>, Responses["hostSettings"]>(
    "hostSettings",
  ),
  updateHostSettings: route<
    Input<typeof hostSettingsWriteSchema>,
    Responses["updateHostSettings"]
  >("updateHostSettings"),
  importHostSettings: route<
    Input<typeof hostSettingsWriteSchema>,
    Responses["importHostSettings"]
  >("importHostSettings"),

  // The Hub API's Operations Dream calls (@dream/protocol/hub-operations.js)
  hubCreateProject: route<
    Input<typeof hubProjectCreateSchema>,
    Responses["hubCreateProject"]
  >("hubCreateProject"),
  hubCreateWorktree: route<
    Input<typeof hubWorktreeCreateSchema>,
    Responses["hubCreateWorktree"]
  >("hubCreateWorktree"),

  // Bots on a host
  listBots: route<Record<string, never>, Responses["listBots"]>("listBots"),
  createBot: route<
    Input<typeof botCreateRequestSchema>,
    Responses["createBot"]
  >("createBot"),
  updateBot: route<
    Input<typeof botUpdateRequestSchema>,
    Responses["updateBot"]
  >("updateBot"),
  removeBot: route<Input<typeof botIdRequestSchema>, Responses["removeBot"]>(
    "removeBot",
  ),
  botInstructions: route<
    Input<typeof botIdRequestSchema>,
    Responses["botInstructions"]
  >("botInstructions"),
  listBotSchedules: route<
    Input<typeof botIdOfRequestSchema>,
    Responses["listBotSchedules"]
  >("listBotSchedules"),
  createBotSchedule: route<
    Input<typeof botScheduleCreateRequestSchema>,
    Responses["createBotSchedule"]
  >("createBotSchedule"),
  updateBotSchedule: route<
    Input<typeof botScheduleUpdateRequestSchema>,
    Responses["updateBotSchedule"]
  >("updateBotSchedule"),
  removeBotSchedule: route<
    Input<typeof botIdRequestSchema>,
    Responses["removeBotSchedule"]
  >("removeBotSchedule"),
  runBotSchedule: route<
    Input<typeof botIdRequestSchema>,
    Responses["runBotSchedule"]
  >("runBotSchedule"),
  listBotRuns: route<
    Input<typeof botIdOfRequestSchema>,
    Responses["listBotRuns"]
  >("listBotRuns"),
  pinBotRun: route<
    Input<typeof botRunPinRequestSchema>,
    Responses["pinBotRun"]
  >("pinBotRun"),
  listBotNotifications: route<
    Input<typeof botIdOfRequestSchema>,
    Responses["listBotNotifications"]
  >("listBotNotifications"),
  botNotificationSummary: route<
    Record<string, never>,
    Responses["botNotificationSummary"]
  >("botNotificationSummary"),
  readBotNotifications: route<
    Input<typeof botNotificationsReadRequestSchema>,
    Responses["readBotNotifications"]
  >("readBotNotifications"),
  deliverBotNotifications: route<
    Input<typeof botNotificationsDeliverRequestSchema>,
    Responses["deliverBotNotifications"]
  >("deliverBotNotifications"),

  // The folder of a new standalone chat, created on its host
  createChatFolder: route<
    Input<typeof chatFolderCreateRequestSchema>,
    Responses["createChatFolder"]
  >("createChatFolder"),
  // A standalone chat turned into a Project, its folder moved on its host
  convertChatFolder: route<
    Input<typeof chatFolderConvertRequestSchema>,
    Responses["convertChatFolder"]
  >("convertChatFolder"),

  // Remote access and paired devices (this machine's operator only)
  remoteAccess: route<Record<string, never>, Responses["remoteAccess"]>(
    "remoteAccess",
  ),
  remoteAccessEnable: route<
    Input<typeof remoteAccessEnableSchema>,
    Responses["remoteAccessEnable"]
  >("remoteAccessEnable"),
  remoteAccessDisable: route<
    Record<string, never>,
    Responses["remoteAccessDisable"]
  >("remoteAccessDisable"),
  remoteAccessCheck: route<
    Record<string, never>,
    Responses["remoteAccessCheck"]
  >("remoteAccessCheck"),
  remotePairingCreate: route<
    Input<typeof remotePairingCreateRequestSchema>,
    Responses["remotePairingCreate"]
  >("remotePairingCreate"),
  remoteSessions: route<Record<string, never>, Responses["remoteSessions"]>(
    "remoteSessions",
  ),
  remoteSessionRevoke: route<
    Input<typeof remoteSessionRevokeRequestSchema>,
    Responses["remoteSessionRevoke"]
  >("remoteSessionRevoke"),
  appTokens: route<Record<string, never>, Responses["appTokens"]>("appTokens"),
  appTokenCreate: route<
    Input<typeof appTokenCreateRequestSchema>,
    Responses["appTokenCreate"]
  >("appTokenCreate"),
  appTokenRevoke: route<
    Input<typeof appTokenRevokeRequestSchema>,
    Responses["appTokenRevoke"]
  >("appTokenRevoke"),

  // The host socket (live traffic: terminals, catalog events)
  hostSocketTicket: route<
    Input<typeof hostSocketTicketRequestSchema>,
    Responses["hostSocketTicket"]
  >("hostSocketTicket"),

  // Terminals (output and input travel on the host socket)
  terminalShells: route<
    Input<typeof terminalEmptyRequestSchema>,
    Responses["terminalShells"]
  >("terminalShells"),
  terminalStart: route<
    Input<typeof terminalStartRequestSchema>,
    Responses["terminalStart"]
  >("terminalStart"),
  terminalStop: route<
    Input<typeof terminalStopRequestSchema>,
    Responses["terminalStop"]
  >("terminalStop"),
  terminalStopAll: route<
    Input<typeof terminalEmptyRequestSchema>,
    Responses["terminalStopAll"]
  >("terminalStopAll"),
  terminalDiagnostics: route<
    Input<typeof terminalEmptyRequestSchema>,
    Responses["terminalDiagnostics"]
  >("terminalDiagnostics"),

  // Other
  mcpImportCandidates: route<
    Input<typeof mcpImportCandidatesRequestSchema>,
    Responses["mcpImportCandidates"]
  >("mcpImportCandidates"),
  /**
   * One route for every GitHub pull request action; the response depends on
   * the action, so the caller names it (`pull-requests/api.ts`).
   */
  codePullRequests: route<
    Input<typeof codePullRequestRequestSchema>,
    Responses["codePullRequests"]
  >("codePullRequests"),
} as const;

export type ApiRouteName = keyof typeof API_ROUTES;

export type ApiRequestOf<Name extends ApiRouteName> =
  (typeof API_ROUTES)[Name] extends ApiRoute<infer Request, unknown>
    ? Request
    : never;

export type ApiResponseOf<Name extends ApiRouteName> =
  (typeof API_ROUTES)[Name] extends ApiRoute<unknown, infer Response>
    ? Response
    : never;

export interface ApiCallOptions {
  signal?: AbortSignal;
  /** Let the request outlive the page (for calls made while unloading). */
  keepalive?: boolean;
  /**
   * The host to send it to. When absent, the host of the project the body
   * names (host-routing.ts), or the local host.
   */
  hostId?: string;
}

export type ApiClient = {
  [Name in ApiRouteName]: (
    request: ApiRequestOf<Name>,
    options?: ApiCallOptions,
  ) => Promise<ApiResponseOf<Name>>;
};

// ── Errors ──────────────────────────────────────────────────────────────

/**
 * A route answered with an error status. `message` is the server's reason
 * (routes answer errors as plain text), or a generic line when it sent none.
 */
export class ApiError extends Error {
  readonly path: string;
  readonly status: number;
  /** The server's own reason, trimmed; empty when it sent none. */
  readonly reason: string;

  constructor(path: string, status: number, reason: string) {
    super(reason || `Request failed (${status}).`);
    this.name = "ApiError";
    this.path = path;
    this.reason = reason;
    this.status = status;
  }
}

/**
 * The message to show for a failed call, most specific first: the server's
 * reason; `statusMessage` for an error status with no reason; any other
 * error's own message (a network failure); `fallback`.
 */
export const getApiErrorMessage = (
  error: unknown,
  fallback: string,
  statusMessage?: (status: number) => string,
) => {
  if (error instanceof ApiError) {
    if (error.reason) {
      return error.reason;
    }
    return statusMessage ? statusMessage(error.status) : fallback;
  }
  return error instanceof Error && error.message ? error.message : fallback;
};

export const isAbortError = (error: unknown) =>
  error instanceof DOMException && error.name === "AbortError";

// ── Transports ──────────────────────────────────────────────────────────

export interface ApiTransportRequest {
  body: unknown;
  method: ApiRoute<unknown, unknown>["method"];
  name: ApiRouteName;
  path: string;
  signal?: AbortSignal;
  keepalive?: boolean;
  hostId?: string;
}

/** Sends one request; resolves with the JSON body or throws `ApiError`. */
export type ApiTransport = (request: ApiTransportRequest) => Promise<unknown>;

/**
 * Sends each request to its host (named, or resolved from the body) with
 * that host's endpoint and credential (connections/host-endpoint.ts).
 * `fetchImpl` replaces the network, for tests.
 */
export const createHttpTransport =
  (fetchImpl?: typeof fetch): ApiTransport =>
  async ({ body, hostId, keepalive, method, path, signal }) => {
    const response = await hostFetch(
      hostId ?? resolveRequestHost(body),
      path,
      {
        body: JSON.stringify(body ?? {}),
        headers: { "Content-Type": "application/json" },
        keepalive,
        method,
        signal,
      },
      fetchImpl,
    );
    if (!response.ok) {
      const reason = await response.text().catch(() => "");
      throw new ApiError(path, response.status, reason.trim());
    }
    return response.json();
  };

export const createApiClient = (transport: ApiTransport): ApiClient => {
  const client = {} as Record<
    ApiRouteName,
    (request: unknown, options?: ApiCallOptions) => Promise<unknown>
  >;
  for (const name of Object.keys(API_ROUTES) as ApiRouteName[]) {
    const { method, path } = API_ROUTES[name];
    client[name] = (request, options) =>
      transport({
        body: request,
        hostId: options?.hostId,
        keepalive: options?.keepalive,
        method,
        name,
        path,
        signal: options?.signal,
      });
  }
  return client as ApiClient;
};

/** The app's client, over HTTP to each host (connections/host-endpoint.ts). */
export const apiClient = createApiClient(createHttpTransport());

// ── Raw file loads ──────────────────────────────────────────────────────

/** A raw route on a host: what fetchApiBlob loads. */
export interface RawHostRequest {
  hostId: string;
  /** The route and its query, an `/api/...` path. */
  path: string;
}

/**
 * A raw route for the project at `projectPath`, on `hostId` when given,
 * otherwise on the host guessed from the path (for callers with only a path).
 */
const rawRoute = (
  route: string,
  projectPath: string,
  filePath: string,
  hostId?: string,
): RawHostRequest => ({
  hostId: hostId ?? resolveRequestHost({ projectPath }),
  path: `${route}?projectPath=${encodeURIComponent(projectPath)}&filePath=${encodeURIComponent(filePath)}`,
});

/** A project file's bytes. */
export const getProjectFileRawUrl = (
  projectPath: string,
  filePath: string,
  hostId?: string,
) => rawRoute(HOST_ROUTES.projectFileRaw.path, projectPath, filePath, hostId);

/** A file's bytes as committed at HEAD. */
export const getProjectGitFileAtHeadRawUrl = (
  projectPath: string,
  filePath: string,
  hostId?: string,
) => rawRoute(HOST_ROUTES.gitFileAtHeadRaw.path, projectPath, filePath, hostId);

/**
 * Loads one of the raw routes above as a blob, with its host's credential,
 * failing with `ApiError` the way the JSON routes do.
 */
export const fetchApiBlob = async (
  { hostId, path }: RawHostRequest,
  { signal }: ApiCallOptions = {},
): Promise<Blob> => {
  const response = await hostFetch(hostId, path, { signal });
  if (!response.ok) {
    const reason = await response.text().catch(() => "");
    throw new ApiError(path, response.status, reason.trim());
  }
  return response.blob();
};
