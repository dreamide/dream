// What each JSON route answers, by its row in the route table
// (host-routes.js). A client fills in the two shapes that are another
// library's: `Message`, the AI SDK's `UIMessage`, and `ParsedDiff`,
// `@pierre/diffs`' `FileDiffMetadata`.
import type {
  BotNotification,
  BotRecord,
  BotRun,
  BotSchedule,
} from "./bots.js";
import type {
  CatalogChangesResponse,
  CatalogResponse,
  CatalogSearchResponse,
  ChatQueueResponse,
  ToolApprovalResolution,
  TranscriptPage,
} from "./catalog.js";
import type {
  CheckpointChangesResponse,
  CheckpointDiffResponse,
  CheckpointRestoreResponse,
} from "./checkpoints.js";
import type {
  ChatFolderConvertResponse,
  ChatFolderResponse,
  HostDirectoriesResponse,
} from "./host-directories.js";
import type { HostSettingsResponse } from "./host-settings.js";
import type {
  HubProjectCreateResponse,
  HubWorktreeCreateResponse,
} from "./hub.js";
import type { McpImportCandidatesResponse } from "./mcp-servers.js";
import type {
  ProjectDirectoryResponse,
  ProjectFileReadResponse,
  ProjectFilesResponse,
  ProjectFileWriteResponse,
  ProjectIconResponse,
  ProjectSearchResponse,
} from "./project-files.js";
import type {
  ProjectGitBranchDeletePreview,
  ProjectGitBranchDeleteResponse,
  ProjectGitBranchesResponse,
  ProjectGitCheckoutResponse,
  ProjectGitCommitMessageResponse,
  ProjectGitCommitResponse,
  ProjectGitCreatePrResponse,
  ProjectGitCreateWorktreeResponse,
  ProjectGitDiffResponse,
  ProjectGitLogResponse,
  ProjectGitPullRequestDetailsResponse,
  ProjectGitPullResponse,
  ProjectGitPushPreviewResponse,
  ProjectGitPushResponse,
  ProjectGitRevertAllResponse,
  ProjectGitRevertFileResponse,
  ProjectGitStatusResponse,
  ProjectGitWorktreeCleanupResponse,
  ProjectGitWorktreeCompareResponse,
  ProjectGitWorktreeMergeResponse,
  ProjectGitWorktreesResponse,
} from "./project-git.js";
import type {
  CliUpdatesResponse,
  CliUpgradeResponse,
  ProviderCommandsResponse,
  ProviderModelsResponse,
  ProviderSkillsResponse,
  UsageLimitsResponse,
} from "./providers.js";
import type {
  AppTokenRecord,
  RemoteAccessStatus,
  RemoteDeviceSession,
  RemotePairing,
} from "./remote-access.js";
import type {
  ClaudeSkillLinkStatus,
  CreateSkillResponse,
  SkillFileContents,
} from "./skills.js";
import type {
  TerminalOutputDiagnostics,
  TerminalShellOption,
  TerminalStartResponse,
} from "./terminals.js";

export interface RouteResponses<Message = unknown, ParsedDiff = unknown> {
  projectDirectory: ProjectDirectoryResponse;
  projectFiles: ProjectFilesResponse;
  readProjectFile: ProjectFileReadResponse;
  writeProjectFile: ProjectFileWriteResponse;
  searchProjectFiles: ProjectSearchResponse;
  projectIcon: ProjectIconResponse;
  gitStatus: ProjectGitStatusResponse;
  gitBranches: ProjectGitBranchesResponse;
  gitCheckout: ProjectGitCheckoutResponse;
  gitBranchDeletePreview: ProjectGitBranchDeletePreview;
  gitBranchDelete: ProjectGitBranchDeleteResponse;
  gitDiff: ProjectGitDiffResponse<ParsedDiff>;
  gitRevertFile: ProjectGitRevertFileResponse;
  gitRevertAll: ProjectGitRevertAllResponse;
  gitCommit: ProjectGitCommitResponse;
  gitCommitMessage: ProjectGitCommitMessageResponse;
  gitPush: ProjectGitPushResponse;
  gitPushPreview: ProjectGitPushPreviewResponse;
  gitFetch: { remote: string };
  gitPull: ProjectGitPullResponse;
  gitRemoteUrl: { url: string };
  gitLog: ProjectGitLogResponse;
  gitCreatePullRequest: ProjectGitCreatePrResponse;
  gitPullRequestDetails: ProjectGitPullRequestDetailsResponse;
  gitWorktrees: ProjectGitWorktreesResponse;
  gitWorktreeCreate: ProjectGitCreateWorktreeResponse;
  gitWorktreeCompare: ProjectGitWorktreeCompareResponse;
  gitWorktreeCompareDiff: ProjectGitDiffResponse<ParsedDiff>;
  gitWorktreeMerge: ProjectGitWorktreeMergeResponse;
  gitWorktreeCleanup: ProjectGitWorktreeCleanupResponse;
  checkpointChanges: CheckpointChangesResponse;
  checkpointDiff: CheckpointDiffResponse<ParsedDiff>;
  checkpointRestore: CheckpointRestoreResponse;
  providerModels: ProviderModelsResponse;
  providerUsageLimits: UsageLimitsResponse;
  cliUpdates: CliUpdatesResponse;
  cliUpgrade: CliUpgradeResponse;
  skills: ProviderSkillsResponse;
  commands: ProviderCommandsResponse;
  readSkill: SkillFileContents;
  createSkill: CreateSkillResponse;
  setSkillEnabled: { ok: true };
  claudeSkillLinks: ClaudeSkillLinkStatus;
  setClaudeSkillLinks: ClaudeSkillLinkStatus;
  stopChatTurn: { stopped: boolean };
  toolApprovalResponse: ToolApprovalResolution;
  submitChat: { id: string; duplicate: boolean };
  chatQueue: ChatQueueResponse;
  controlChatQueue: ChatQueueResponse;
  catalog: CatalogResponse;
  catalogChanges: CatalogChangesResponse;
  catalogTranscript: Message[];
  catalogTranscriptPage: TranscriptPage<Message>;
  catalogSearch: CatalogSearchResponse;
  saveCatalogTranscript: { saved: boolean };
  callBrowserTool: unknown;
  hostDirectories: HostDirectoriesResponse;
  hostSettings: HostSettingsResponse;
  updateHostSettings: HostSettingsResponse;
  importHostSettings: { imported: boolean };
  hubCreateProject: HubProjectCreateResponse;
  hubCreateWorktree: HubWorktreeCreateResponse;
  listBots: { bots: BotRecord[] };
  createBot: { bot: BotRecord };
  updateBot: { bot: BotRecord };
  removeBot: { removed: boolean };
  botInstructions: { instructions: string };
  listBotSchedules: { schedules: BotSchedule[] };
  createBotSchedule: { schedule: BotSchedule };
  updateBotSchedule: { schedule: BotSchedule };
  removeBotSchedule: { removed: boolean };
  runBotSchedule: { chatId: string; run: BotRun };
  listBotRuns: { runs: BotRun[] };
  pinBotRun: { run: BotRun };
  listBotNotifications: { notifications: BotNotification[] };
  botNotificationSummary: {
    unread: Record<string, number>;
    runChatIds: string[];
  };
  readBotNotifications: { marked: number };
  deliverBotNotifications: { notifications: BotNotification[] };
  createChatFolder: ChatFolderResponse;
  convertChatFolder: ChatFolderConvertResponse;
  remoteAccess: RemoteAccessStatus;
  remoteAccessEnable: RemoteAccessStatus;
  remoteAccessDisable: RemoteAccessStatus;
  remoteAccessCheck: RemoteAccessStatus;
  remotePairingCreate: RemotePairing;
  remoteSessions: { sessions: RemoteDeviceSession[] };
  remoteSessionRevoke: { session: RemoteDeviceSession };
  appTokens: { tokens: AppTokenRecord[] };
  appTokenCreate: { appToken: AppTokenRecord; token: string };
  appTokenRevoke: { appToken: AppTokenRecord };
  hostSocketTicket: { ticket: string };
  terminalShells: TerminalShellOption[];
  terminalStart: TerminalStartResponse;
  terminalStop: boolean;
  terminalStopAll: boolean;
  terminalDiagnostics: TerminalOutputDiagnostics[];
  mcpImportCandidates: McpImportCandidatesResponse;
  codePullRequests: unknown;
}
