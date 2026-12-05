import type { FileDiffMetadata } from "@pierre/diffs/react";
import type { UIMessage } from "ai";
import type { AppLocale } from "@/i18n/config";
import type { SparklesPaletteName } from "@/lib/sparkles-palettes";

export type AiProvider =
  | "openai"
  | "anthropic"
  | "opencode"
  | "grok"
  | "antigravity";
export type AccentColor =
  | "black-white"
  | "red"
  | "orange"
  | "amber"
  | "yellow"
  | "lime"
  | "green"
  | "emerald"
  | "teal"
  | "cyan"
  | "sky"
  | "blue"
  | "indigo"
  | "violet"
  | "purple"
  | "fuchsia"
  | "pink"
  | "rose";
export type BaseColor = "neutral" | "gray" | "zinc" | "stone" | "slate";
export type ModelSpeed = "standard" | "fast";
export type ReasoningEffort = "low" | "medium" | "high" | "xhigh" | "max";
export type ChatPermissionMode = "ask" | "auto-accept-edits" | "full-access";
export type ChatSortOrder =
  | "recent"
  | "createdDesc"
  | "createdAsc"
  | "titleAsc";

export interface ChatBranchPoint {
  chatId: string;
  messageId: string;
}

export interface ChatConfig {
  branchedFrom: ChatBranchPoint | null;
  /** The Chat that launched this delegated task, as reported by its Host. */
  delegatedByChatId?: string;
  id: string;
  messageCount: number;
  permissionMode: ChatPermissionMode;
  pinned: boolean;
  projectId: string;
  title: string;
  provider: AiProvider;
  model: string;
  modelSpeed: ModelSpeed;
  reasoningEffort: ReasoningEffort | null;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  remoteConversationId: string | null;
  remoteConversationModel: string | null;
  remoteConversationModelSpeed: ModelSpeed | null;
  remoteConversationProjectPath: string | null;
  sparklesPalette: SparklesPaletteName;
}

export interface ChatTitleResponse {
  title: string;
}

export interface ProjectReference {
  kind: "file" | "folder";
  name: string;
  parentPath: string;
  path: string;
}

export type ProviderSkillScope =
  | "project"
  | "user"
  | "system"
  | "plugin"
  | "admin";

/**
 * An Agent Skill (SKILL.md folder) or legacy command file that the selected
 * provider can invoke. Discovered by the main process the same way each
 * provider CLI discovers it; Dream never loads the skill body itself.
 */
export interface ProviderSkill {
  argumentHint?: string;
  description: string;
  directory: string;
  displayName?: string;
  enabled: boolean;
  kind: "skill" | "command";
  name: string;
  path: string;
  pluginId?: string;
  provider: AiProvider;
  scope: ProviderSkillScope;
  shortDescription?: string;
  /** Where the provider found it: claude, codex, agents, opencode. */
  source: string;
  /**
   * The provider does not load this skill itself (a `.agents/skills` skill
   * listed for Claude Code): a mention points the agent at its SKILL.md.
   */
  readByPath?: true;
  /** `user-invocable: false`: the model may use it, but it is hidden from menus. */
  userInvocable?: false;
  /** `disable-model-invocation`: only runs when the user mentions it. */
  userInvocationOnly?: true;
}

export interface ProviderSkillsResponse {
  errors: string[];
  provider: AiProvider;
  skills: ProviderSkill[];
}

/**
 * A command the provider's agent runs itself, sent as a message whose first
 * token is `/name` (electron/api/commands/index.js). `source` is "builtin"
 * only where the provider marks its own.
 */
export interface AgentCommand {
  aliases: string[];
  argumentHint: string;
  description: string;
  name: string;
  source: "builtin" | "custom";
}

export interface ProviderCommandsResponse {
  commands: AgentCommand[];
  errors: string[];
  provider: AiProvider;
}

export interface StashItem {
  createdAt: string;
  id: string;
  model: string;
  modelSpeed: ModelSpeed;
  /** Missing on older items, which open a new chat. */
  newChat?: boolean;
  permissionMode: ChatPermissionMode;
  provider: AiProvider;
  reasoningEffort: ReasoningEffort | null;
  references: ProjectReference[];
  text: string;
  updatedAt: string;
}

/**
 * A saved prompt the user can run in any project's chat, as often as needed.
 * Saved prompts are app-wide: none belongs to a project.
 */
export interface SavedPrompt {
  createdAt: string;
  /** A random UUID, unique across the app. */
  id: string;
  name: string;
  /** Sent to the agent as written. */
  prompt: string;
  updatedAt: string;
}

export interface ProjectConfig {
  id: string;
  /**
   * The host the project lives on (its files, agents, terminals). Absent
   * for the local host; an SSH host's id otherwise.
   */
  hostId?: string;
  icon: ProjectIconInfo | null;
  lastUsedAt: string | null;
  name: string;
  path: string;
  runCommand: string;
  browserUrl: string;
  provider: AiProvider;
  model: string;
  modelSpeed: ModelSpeed;
  reasoningEffort: ReasoningEffort | null;
  ui: ProjectUiState;
  worktree: ProjectWorktreeInfo | null;
  /**
   * Set on a Project whose folder Dream made rather than one the user
   * opened: a standalone chat's chat folder (`~/.dream/chats` on its Host)
   * or a Bot's home (`~/.dream/bots`).
   */
  standalone: ProjectStandaloneInfo | null;
}

/** How far a Bot's turns may act without asking, at most. */
export type BotPermissionLimit = "ask" | "auto-accept-edits" | "full-access";

/** A Bot's MCP server as clients see it: its secrets' names, not values. */
export interface BotMcpServer extends McpServerConfig {
  envKeys: string[];
  headerKeys: string[];
}

/**
 * A Bot as its Host's catalog shares it (GLOSSARY.md, Bot). Its Project is
 * the standalone project of kind `bot` named by `projectId`.
 */
export interface BotRecord {
  id: string;
  projectId: string;
  homeChatId: string;
  name: string;
  avatar: { color?: string; emoji?: string; image?: string };
  provider: AiProvider;
  model: string;
  modelSpeed: ModelSpeed;
  reasoningEffort: ReasoningEffort | null;
  permissionLimit: BotPermissionLimit;
  mcpServers: BotMcpServer[];
  createdAt: string;
  updatedAt: string;
}

export type BotScheduleKind = "cron" | "interval" | "once";

/** When a Bot works on its own (electron/host/bot-scheduler.js). */
export interface BotSchedule {
  id: string;
  botId: string;
  kind: BotScheduleKind;
  /** A cron expression, minutes for an interval, or an ISO time. */
  spec: string;
  timezone: string;
  prompt: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  missedPolicy: "run-once" | "skip";
  createdBy: "user" | "bot";
  createdAt: string;
  updatedAt: string;
}

/** One time a Bot worked on its own, or was due to and did not. */
export interface BotRun {
  id: string;
  botId: string;
  scheduleId: string | null;
  chatId: string | null;
  runId: string | null;
  trigger: "schedule" | "manual";
  scheduledFor: string | null;
  firedAt: string;
  status: string;
  reason: string | null;
  notified: boolean;
  pinned: boolean;
  /** What it was asked: its chat's title, or its schedule's prompt. */
  title: string | null;
  /** When its Chat run ended, once it has. */
  finishedAt: string | null;
}

/**
 * What a Bot told its user (electron/host/bot-notification-store.js): a
 * message it sent, or a run of its that failed or waits on an approval.
 */
export interface BotNotification {
  id: string;
  botId: string;
  /** The Bot run it is about, if any. */
  runId: string | null;
  /** The chat it opens, if it still exists. */
  chatId: string | null;
  kind: "message" | "failed" | "approval";
  /** The message's headline; for a run, what the run was asked. */
  title: string;
  /** The message's details; for a failed run, why. */
  body: string;
  urgency: "low" | "normal" | "high";
  createdAt: string;
  readAt: string | null;
}

export type McpServerTransport = "stdio" | "http" | "sse";

export interface McpServerConfig {
  id: string;
  name: string;
  transport: McpServerTransport;
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  enabled: boolean;
  createdAt: string;
}

export interface ProjectIconInfo {
  path: string;
  mimeType: string;
  source: string;
  mtimeMs: number;
}

export type ProjectStandaloneInfo =
  | {
      /** A standalone chat's Project, in the Chats view. */
      kind: "chat";
      createdAt: string;
    }
  | {
      /** A Bot's Project, in the Bots view; its folder is the bot home. */
      kind: "bot";
      botId: string;
      createdAt: string;
    };

export interface ProjectWorktreeInfo {
  kind: "worktree";
  parentProjectId: string | null;
  repoRoot: string;
  mainWorktreePath: string;
  branch: string;
  baseRef: string | null;
  managed: boolean;
  createdAt: string;
}

export interface AppSettings {
  archiveChatsAfterDays: number;
  autoCompactContext: boolean;
  defaultModel: string;
  defaultGitGenerationModel: string;
  defaultGitGenerationModelSpeed: ModelSpeed;
  /** `null` is the model's default (medium), like `defaultReasoningEffort`. */
  defaultGitGenerationReasoningEffort: ReasoningEffort | null;
  defaultModelSpeed: ModelSpeed;
  defaultPermissionMode: ChatPermissionMode;
  defaultReasoningEffort: ReasoningEffort | null;
  /**
   * Providers switched off in settings. Their selected models are kept so
   * switching a provider back on restores them.
   */
  disabledProviders: AiProvider[];
  changeCheckpoints: boolean;
  /**
   * Desktop notifications when a chat finishes, fails or needs an answer
   * while the window is in the background.
   */
  chatNotifications: boolean;
  /**
   * A sound when a chat finishes, fails or needs an answer, whether or not
   * the window is focused.
   */
  chatNotificationSound: boolean;
  expandToolCalls: boolean;
  /**
   * Bring the browser panel and tab to the front whenever an agent uses the
   * browser. Off, agents work in background tabs.
   */
  followAgentBrowser: boolean;
  groupToolCalls: boolean;
  /**
   * Keyboard shortcuts the user changed, by action id
   * (`src/lib/keybindings/actions.ts`): a chord such as `Mod+Shift+n`, or
   * `null` for no shortcut. Actions not listed use their default.
   */
  keybindings: Record<string, string | null>;
  openAiSelectedModels: string[];
  anthropicSelectedModels: string[];
  openCodeSelectedModels: string[];
  grokSelectedModels: string[];
  antigravitySelectedModels: string[];
  locale: AppLocale;
  mcpServers: McpServerConfig[];
  showReasoningSummaries: boolean;
  shellPath: string;
  /** SSH hosts projects can live on. */
  sshHosts: SshHostConfig[];
}

export interface PanelVisibility {
  left: boolean;
  middle: boolean;
  right: boolean;
}

export interface PanelSizes {
  chatHistoryPanelWidth: number;
  leftSidebarWidth: number;
  rightPanelWidth: number;
  terminalHeight: number;
}

export type BotPanelView = "botActivity" | "botSchedules" | "botIdentity";

export type RightPanelView =
  | "git"
  | "browser"
  | "explorer"
  | "terminal"
  | "stash"
  // A Bot's right-panel views; only a bot project shows them (GLOSSARY.md, Bot).
  | BotPanelView;

/** A tab of the Git right-panel view. */
export type GitPanelTab = "changes" | "log" | "pull-request";

/** Top-level surface shown by the shell; not owned by any project. */
export type AppView = "code";

export interface ProjectUiState {
  activeChatId: string | null;
  openChatIds: string[];
  chatColumnWidths: Record<string, number>;
  chatHistoryPanelOpen: boolean;
  changesDiffWordWrap: boolean;
  fileEditorWordWrap: boolean;
  multiChat: boolean;
  panelSizes: PanelSizes;
  rightPanelOpen: boolean;
  rightPanelView: RightPanelView;
  stashItems: StashItem[];
}

/** An SSH host the user has added (Settings > SSH hosts). */
export interface SshHostConfig {
  /** The app's id for the host; projects and requests are routed by it. */
  id: string;
  /** What to call it in the UI. */
  label: string;
  /** What you would type after `ssh`: an ~/.ssh/config alias or user@host. */
  target: string;
}

/**
 * Who a host is and what it speaks, as it describes itself (listed with
 * its catalog): its persistent identity and protocol. No paths, no
 * credentials. Hosts older than identities list none.
 */
export interface HostDescriptor {
  /** The host's persistent id, the same through any route and restart. */
  hostId: string;
  /** `SHA256:` and the digest of `publicKey`, as ssh prints keys. */
  fingerprint: string;
  /** The host's Ed25519 public key (SPKI DER, base64). */
  publicKey: string;
  hostProtocolVersion: number;
  capabilities: string[];
  /** The app version the host was built from. */
  version: string | null;
}

/** One way this client reaches a host. */
export type HostRoute =
  /** The host inside this app. */
  | { id: string; kind: "local" }
  /** An SSH host from Settings, by its id there. */
  | { id: string; kind: "ssh"; sshHostId: string }
  /** Native desktop route; its opaque credential reference contains no secret. */
  | { id: string; kind: "https"; origin: string; credentialId: string }
  /**
   * The paired host that serves this page (a browser client): its origin.
   * Unlike `local`, it is pinned like any route: a different host there is
   * refused.
   */
  | { id: string; kind: "origin"; origin: string };

/**
 * One route to dial, as the desktop bridge carries it: an SSH route with
 * its target from Settings, or a paired HTTPS route
 * (electron/shared/routes-to-dial.js).
 */
export type DialRoute =
  | { id: string; kind: "ssh"; target: string }
  | { id: string; kind: "https"; origin: string; credentialId: string };

/** Connecting one connection id: its routes to dial and its pinned host. */
export interface HostConnectRequest {
  hostId: string;
  routes: DialRoute[];
  expectedIdentity: { hostId: string; fingerprint: string | null } | null;
}

/**
 * A host this client has verified (electron/shared/host-connections.js):
 * which persistent host one of its connection ids reaches. Saved the first
 * time a route is verified; a connection without one routes by its id.
 */
export interface SavedHostConnection {
  version: 1;
  /**
   * The client's connection id: what its projects, workspace rows and
   * requests name the host by (`local`, or an SSH host's id).
   */
  id: string;
  /** The persistent host it reaches (HostDescriptor.hostId). */
  hostId: string;
  fingerprint: string | null;
  label?: string;
  /** When a route first confirmed this host. */
  verifiedAt: string | null;
  routes: HostRoute[];
}

export type HostConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "failed";

/**
 * Why the route supervisor refused a connection for good
 * (electron/shared/route-supervisor.js): the host refused this client's
 * credential, the route reaches another host than the one pinned, or the
 * host speaks a protocol this app does not.
 */
export type HostRefusal = "unauthorized" | "identity" | "protocol";

export interface HostStatusEvent {
  hostId: string;
  state: HostConnectionState;
  error: string | null;
  version: string | null;
  /** Set when `failed` because every route was refused for this reason. */
  refusal?: HostRefusal | null;
  routeId?: string | null;
  routes?: HostRouteRuntimeState[];
}

/** Public route readiness; credentials and endpoints remain with the adapter. */
export interface HostRouteRuntimeState {
  routeId: string;
  state: "idle" | "connecting" | "ready" | "cooldown" | "blocked";
  error: string | null;
  retryAt: number | null;
}

export interface HostPromptEvent {
  promptId: number;
  hostId: string | null;
  target: string | null;
  /** `confirm` for yes/no (an unknown host key), `secret` otherwise. */
  kind: "secret" | "confirm";
  message: string;
}

/** One client's workspace row for a project on some host. */
export interface PersistedWorkspaceProject {
  hostId: string;
  projectId: string;
  status: "open" | "closed";
  sortOrder: number;
  ui: unknown;
  lastUsedAt: string | null;
  /** The project's catalog fields, cached for while its host is away. */
  snapshot: Record<string, unknown>;
}

/**
 * What the client keeps (the main process's state:load): the top-level
 * state from config, saved prompts, and its workspace rows. Raw; the
 * renderer merges it with each host's catalog and decodes the result.
 */
export interface PersistedWorkspace {
  [key: string]: unknown;
  workspaceProjects: PersistedWorkspaceProject[];
}

/**
 * What changed in the client's workspace since its last save
 * (store/workspace-save.ts): the main process writes only these.
 */
export interface WorkspaceChanges {
  /** Config rows whose value changed, by key (settings are `settings.*`). */
  config?: Record<string, unknown>;
  /** Every saved prompt, when any of them changed. */
  savedPrompts?: SavedPrompt[];
  /** Whole rows to write. */
  upsertRows?: PersistedWorkspaceProject[];
  /** Rows of a host this window has not loaded: status and place only. */
  moveRows?: PersistedWorkspaceProject[];
  removeRows?: { hostId: string; projectId: string }[];
}

export interface PersistedIdeState {
  projects: ProjectConfig[];
  closedProjects: ProjectConfig[];
  activeProjectId: string | null;
  appView: AppView;
  /** The hosts this client has verified, by connection id. */
  hostConnections: SavedHostConnection[];
  /** Every saved prompt in the app, in the order Settings > Prompts lists them. */
  savedPrompts: SavedPrompt[];
  activeBrowserTabIdByProject: Record<string, string | null>;
  browserTabsByProject: Record<string, BrowserTabState[]>;
  settings: AppSettings;
  chats: ChatConfig[];
  chatSort: ChatSortOrder;
  messagesByChatId: Record<string, UIMessage[]>;
}

export interface TerminalDataEvent {
  /** The terminal session (one project can have several). */
  sessionId: string;
  chunk: string;
  generation?: string;
  sequence?: number;
}

export interface TerminalOutputAcknowledgment {
  /** The terminal session (one project can have several). */
  sessionId: string;
  generation: string;
  sequence: number;
}

export interface TerminalOutputDiagnostics {
  /** The terminal session (one project can have several). */
  sessionId: string;
  outstanding: number;
  queued: number;
  pendingBatches: number;
  paused: boolean;
  peakOutstanding: number;
  maxAcknowledgmentMs: number;
  pauseDurationMs: number;
}

export interface TerminalStatusEvent {
  /** The terminal session (one project can have several). */
  sessionId: string;
  status: "running" | "stopped";
  transport?: "pty" | "pipe";
  shell?: string;
  pid?: number;
  code?: number | null;
  signal?: NodeJS.Signals | null;
}

export interface BrowserErrorEvent {
  projectId?: string;
  tabId?: string;
  code: number | string;
  description: string;
}

export interface BrowserTabState {
  canGoBack: boolean;
  canGoForward: boolean;
  id: string;
  title: string;
  url: string;
  zoomFactor?: number;
}

/** Renderer -> main: a `<webview>` guest is mounted for a browser tab. */
export interface BrowserGuestPayload {
  projectId: string;
  tabId: string;
  webContentsId?: number;
}

export type BrowserAgentCommandType =
  | "list-tabs"
  | "show-tab"
  | "open-tab"
  | "close-tab";

/** Main -> renderer: a request from an agent browser tool. */
export interface BrowserAgentCommand {
  id: string;
  /**
   * `activate` brings the tab to the front (browser_activate_tab). Without
   * it the agent works in the background unless the user follows the agent.
   */
  payload?: { activate?: boolean; tabId?: string; url?: string };
  projectId: string;
  type: BrowserAgentCommandType;
}

export interface BrowserAgentTabInfo {
  active: boolean;
  /** An agent has used this tab; it stays loaded in the background. */
  agent: boolean;
  id: string;
  title: string;
  url: string;
}

export type BrowserAgentCommandResult = Record<string, unknown>;

export interface BrowserAgentCommandResponse {
  error?: string;
  id: string;
  ok: boolean;
  result?: BrowserAgentCommandResult;
}

/** Main -> renderer: an agent tool started or finished driving the browser. */
export interface BrowserAgentActivityEvent {
  active: boolean;
  projectId: string;
  tool: string;
  tools: string[];
}

export type UpdateState =
  | "idle"
  | "disabled"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "not-available"
  | "error";

export interface UpdateProgress {
  bytesPerSecond: number;
  percent: number;
  total: number;
  transferred: number;
}

export interface UpdateStatusEvent {
  currentVersion: string;
  enabled: boolean;
  error: string | null;
  manual: boolean;
  progress: UpdateProgress | null;
  releaseDate: string | null;
  showDetailedStatus: boolean;
  state: UpdateState;
  updatedAt: string;
  updateVersion: string | null;
}

export type ProjectGitChangeStatus =
  | "modified"
  | "added"
  | "renamed"
  | "copied"
  | "deleted"
  | "untracked";

export interface ProjectGitStatusEntry {
  addedLines: number;
  path: string;
  previousPath: string | null;
  removedLines: number;
  staged: boolean;
  status: ProjectGitChangeStatus;
  unstaged: boolean;
}

export interface ProjectGitStatusResponse {
  addedLines: number;
  aheadCount: number;
  baseBranch: string | null;
  branch: string | null;
  changes: ProjectGitStatusEntry[];
  behindCount: number;
  fileCount: number;
  hasStagedChanges: boolean;
  hasUnstagedChanges: boolean;
  isRepo: boolean;
  remoteName: string | null;
  removedLines: number;
  repoRoot: string | null;
  stagedCount: number;
  unstagedCount: number;
  upstreamBranch: string | null;
}

/** Why a listed branch cannot be deleted from where it is listed. */
export type ProjectGitBranchDeleteBlock = "base" | "current" | "main-checkout";

export interface ProjectGitBranchEntry {
  /** The worktree that has the branch checked out, if any. */
  checkedOutAt: string | null;
  current: boolean;
  deleteBlockedReason: ProjectGitBranchDeleteBlock | null;
  name: string;
}

export interface ProjectGitBranchesResponse {
  branches: ProjectGitBranchEntry[];
  currentBranch: string | null;
  isRepo: boolean;
  repoRoot: string | null;
}

export interface ProjectGitCheckoutResponse extends ProjectGitBranchesResponse {
  created: boolean;
}

export interface ProjectGitBranchDeleteResponse
  extends ProjectGitBranchesResponse {
  deleted: string;
}

/** What deleting a branch would cost, and what stands in its way. */
export interface ProjectGitBranchDeletePreview {
  baseBranch: string | null;
  blockedReason: ProjectGitBranchDeleteBlock | null;
  branch: string;
  /** The worktree that would have to go with the branch, if any. */
  checkedOutAt: string | null;
  /** Sent back as the confirmed head to delete an unmerged branch. */
  head: string | null;
  /** Commits that are in neither the base branch nor on any remote. */
  localOnlyCount: number | null;
  pullRequest: ProjectGitPullRequest | null;
  /** Commits not in the base branch; null when there is none to compare. */
  unmergedCount: number | null;
}

export interface ProjectGitWorktreeInfo {
  appManaged: boolean;
  bare: boolean;
  branch: string | null;
  commit: string | null;
  detached: boolean;
  locked: boolean;
  path: string;
  prunable: boolean;
}

export interface ProjectGitWorktreesResponse {
  isRepo: boolean;
  mainWorktreePath: string | null;
  repoRoot: string | null;
  worktrees: ProjectGitWorktreeInfo[];
}

export interface ProjectGitCreateWorktreeResponse {
  baseRef: string | null;
  branch: string;
  mainWorktreePath: string;
  path: string;
  repoRoot: string;
}

/** A pull request GitHub has for a branch, as `gh` reports it. */
export interface ProjectGitPullRequest {
  isDraft: boolean;
  mergedAt: string | null;
  number: number;
  state: "open" | "closed" | "merged";
  url: string;
}

export interface ProjectGitWorktreeCompareResponse {
  aheadCount: number;
  baseBranch: string;
  baseExistsLocally: boolean;
  behindCount: number;
  branch: string;
  commits: ProjectGitPushPreviewCommit[];
  compareRef: string;
  files: ProjectGitStatusEntry[];
  ghAvailable: boolean;
  mainBranch: string | null;
  mainClean: boolean;
  mainDirtyCount: number;
  mainInProgressOperation: boolean;
  mainWorktreePath: string;
  mergeBase: string | null;
  /** The branch's pull request, when GitHub knows of one (needs `gh`). */
  pullRequest: ProjectGitPullRequest | null;
  remoteName: string | null;
  totalCommits: number;
  truncated: boolean;
  upstreamBranch: string | null;
  worktreePath: string;
  worktreeStatus: ProjectGitStatusResponse;
}

export type ProjectGitWorktreeMergeResponse =
  | {
      baseBranch: string;
      branch: string;
      fastForward: boolean;
      mainWorktreePath: string;
      mergeCommit: string;
      previousMainBranch: string | null;
      status: "merged";
    }
  | {
      baseBranch: string;
      branch: string;
      conflictingFiles: string[];
      mainWorktreePath: string;
      previousMainBranch: string | null;
      status: "conflict";
    };

export interface ProjectGitWorktreeCleanupResponse {
  branch: string | null;
  branchDeleted: boolean;
  branchDeleteError: string | null;
  path: string;
  pruned: boolean;
  removed: true;
}

export interface ProjectGitDiffResponse {
  branch: string | null;
  diff: string;
  filePath: string;
  parsedDiff: FileDiffMetadata | null;
  previousPath: string | null;
  status: ProjectGitChangeStatus;
}

export type CheckpointChangeStatus =
  | "added"
  | "modified"
  | "deleted"
  | "renamed";

export interface CheckpointChangeEntry {
  additions: number;
  binary: boolean;
  deletions: number;
  filePath: string;
  modifiedSince: boolean;
  previousPath: string | null;
  status: CheckpointChangeStatus;
}

export interface CheckpointChangesResponse {
  complete: boolean;
  files: CheckpointChangeEntry[];
}

export interface CheckpointDiffResponse {
  binary: boolean;
  diff: string;
  filePath: string;
  parsedDiff: FileDiffMetadata | null;
  previousPath: string | null;
  status: CheckpointChangeStatus;
}

export type CheckpointRestoreMode = "merge" | "overwrite";

export interface CheckpointRestoreResult {
  filePath: string;
  message: string | null;
  status: "restored" | "conflict" | "error";
}

export interface CheckpointRestoreResponse {
  results: CheckpointRestoreResult[];
}

export interface ProjectGitCommitResponse {
  commitHash: string | null;
  commitMessage: string;
  committed: boolean;
  status: ProjectGitStatusResponse;
}

export interface ProjectGitCommitMessageResponse {
  commitMessage: string;
}

export interface ProjectGitPushPreviewCommit {
  authorDate: string;
  authorName: string;
  hash: string;
  shortHash: string;
  subject: string;
}

export interface ProjectGitLogCommit {
  authorDate: string;
  authorEmail: string;
  authorName: string;
  hash: string;
  /** Parent hashes, first parent first; two or more for a merge. */
  parents: string[];
  refs: string[];
  shortHash: string;
  subject: string;
}

export interface ProjectGitLogResponse {
  commits: ProjectGitLogCommit[];
  hasMore: boolean;
}

export interface ProjectGitPushPreviewResponse {
  aheadCount: number;
  baseRef: string | null;
  behindCount: number;
  branch: string;
  commits: ProjectGitPushPreviewCommit[];
  remoteName: string | null;
  target: string;
  totalCommits: number;
  truncated: boolean;
  upstreamBranch: string | null;
}

export type ProjectGitPullResponse =
  | {
      /** Absent from older hosts, which only fast-forward. */
      status?: "pulled";
      commitCount: number;
      upstreamBranch: string;
      /** A merge commit joined local and remote work that had diverged. */
      merged?: boolean;
      /** Local work that had diverged was replayed on the remote branch. */
      rebased?: boolean;
      /**
       * The commits the pull brought in, newest first and capped like the push
       * preview, and the files they changed. Absent from older hosts.
       */
      commits?: ProjectGitPushPreviewCommit[];
      files?: ProjectGitStatusEntry[];
      truncated?: boolean;
    }
  | {
      /** The merge or rebase conflicted and was aborted; nothing changed. */
      status: "conflict";
      commitCount: 0;
      upstreamBranch: string;
      conflictingFiles: string[];
      /** The strategy that conflicted. Absent from older hosts, which merge. */
      strategy?: ProjectGitPullStrategy;
    };

/** How a pull joins diverged work: merge, merge favouring a side, or rebase. */
export type ProjectGitPullStrategy = "merge" | "ours" | "theirs" | "rebase";

export type ProjectGitPulledResponse = Extract<
  ProjectGitPullResponse,
  { status?: "pulled" }
>;

export interface ProjectGitPushResponse {
  branch: string;
  commit: ProjectGitCommitResponse | null;
  pushed: boolean;
  status: ProjectGitStatusResponse;
  upstreamBranch: string | null;
}

export type ProjectGitCreatePrNextStep =
  | "create"
  | "push-create"
  | "commit-push-create";

export interface ProjectGitCreatePrResponse {
  baseBranch: string;
  commit: ProjectGitCommitResponse | null;
  draft: boolean;
  headBranch: string;
  push: ProjectGitPushResponse | null;
  status: ProjectGitStatusResponse;
  title: string;
  url: string | null;
}

export interface ProjectGitPullRequestDetailsResponse {
  baseBranch: string;
  commitMessage: string | null;
  description: string;
  headBranch: string;
  title: string;
}

export interface StartTerminalPayload {
  /** The terminal session (one project can have several). */
  sessionId: string;
  cwd: string;
  command?: string;
  shellPath?: string;
  strictCwd?: boolean;
}

export interface TerminalShellOption {
  id: string;
  label: string;
  shellPath: string;
}

export interface TerminalInputPayload {
  /** The terminal session (one project can have several). */
  sessionId: string;
  data: string;
}

export interface TerminalResizePayload {
  /** The terminal session (one project can have several). */
  sessionId: string;
  cols: number;
  rows: number;
}

export interface BrowserUpdatePayload {
  clearCache?: boolean;
  clearCookies?: boolean;
  openDevTools?: boolean;
  projectId?: string;
  tabId?: string;
  takeScreenshot?: boolean;
  webContentsId?: number;
}

export interface BrowserCapturePayload {
  /** Area of the guest view to capture, in device-independent pixels. */
  rect?: { height: number; width: number; x: number; y: number };
  webContentsId: number;
}

export interface BrowserCaptureResult {
  dataUrl: string;
  height: number;
  title: string;
  url: string;
  width: number;
}

/** Result of the Ctrl/Cmd+Shift+S app screenshot. */
export type AppScreenshotResult =
  | { status: "saved"; filePath: string }
  /** Copied to the clipboard; the Save dialog was cancelled. */
  | { status: "cancelled" }
  /** Copied to the clipboard, but writing the PNG file failed. */
  | { status: "copied"; error: string }
  | { status: "failed"; error: string };

/** How the home host runs: in its own process, or inside the app. */
export type HomeHostMode = "detached" | "in-process";

export interface DesktopApi {
  isElectron: true;
  apiSessionToken: string;
  hostMode?: HomeHostMode;
  initialThemePreferences?: {
    accentColor?: string;
    baseColor?: string;
    theme?: "dark" | "light" | "system";
  };

  openExternal: (url: string) => Promise<boolean>;
  openPath: (path: string) => Promise<boolean>;
  writeClipboardText: (text: string) => Promise<boolean>;
  /** Copies PNG bytes to the clipboard; false if not a PNG or the write failed. */
  writeClipboardImage: (png: Uint8Array) => Promise<boolean>;
  saveTextFile: (payload: {
    contents: string;
    defaultPath?: string;
    title?: string;
  }) => Promise<boolean>;

  captureAppScreenshot: () => Promise<AppScreenshotResult>;
  showScreenshotInFolder: (path: string) => Promise<boolean>;
  onAppScreenshotRequested: (listener: () => void) => () => void;

  /** A desktop notification; clicking it focuses the window. */
  showNotification: (payload: {
    body: string;
    /** Sent back with the click, to open that chat. */
    chatId: string;
    /** Without the system's sound. */
    silent?: boolean;
    /** Sent back with the click: which notification it was. */
    tag?: string;
    title: string;
  }) => Promise<boolean>;
  onNotificationClicked: (
    listener: (event: { chatId: string; tag?: string }) => void,
  ) => () => void;

  /**
   * The words of the tray the desktop shows when its window is closed while
   * a Bot schedule on the home host will run.
   */
  setTrayLabels: (labels: {
    open: string;
    quit: string;
    tooltip: string;
  }) => void;

  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<void>;
  windowClose: () => Promise<void>;

  pickProjectDirectory: () => Promise<string | null>;

  /** The host aliases in the user's ssh config, for suggesting targets. */
  listSshConfigHosts: () => Promise<string[]>;

  /**
   * Connects a host over its routes to dial (an SSH host's daemon is started
   * or reused there). With an expected identity, only that host: any other
   * is refused, then and on every reconnect.
   */
  connectHost: (payload: HostConnectRequest) => Promise<{
    hostProtocolVersion: number;
    version: string | null;
    /** The host's persistent id; null from a host too old to say. */
    hostId: string | null;
    fingerprint: string | null;
    routeId?: string;
    routes?: HostRouteRuntimeState[];
  }>;
  /**
   * Pairs with a short code created on the host, which redeems it for this
   * desktop's session at once. `cancelHostPairing` with the same attempt id
   * stops an attempt in flight.
   */
  pairHostWithCode: (payload: {
    address: string;
    code: string;
    attemptId: string;
    knownIdentities?: { hostId: string; fingerprint: string | null }[];
    deviceName?: string;
    expectedHostId?: string;
    expectedFingerprint?: string | null;
  }) => Promise<{ credentialId: string; origin: string; host: HostDescriptor }>;
  cancelHostPairing: (attemptId: string) => Promise<boolean>;
  forgetHostCredential: (credentialId: string) => Promise<boolean>;
  disconnectHost: (hostId: string) => Promise<boolean>;
  getHostState: (hostId: string) => Promise<HostConnectionState>;
  /** Forwards an SSH host's port here; resolves with the local port. */
  forwardHostPort: (hostId: string, port: number) => Promise<number>;
  onHostStatus: (listener: (event: HostStatusEvent) => void) => () => void;
  /** ssh asks something (a password, a 2FA code, an unknown host key). */
  onHostPrompt: (listener: (event: HostPromptEvent) => void) => () => void;
  /** Answers a prompt; null declines it. */
  answerHostPrompt: (promptId: number, answer: string | null) => void;

  /** This client's workspace; the renderer merges it with host catalogs. */
  loadState: () => Promise<PersistedWorkspace>;
  /** Saves what changed in the workspace (not catalog rows). */
  saveWorkspaceChanges: (changes: WorkspaceChanges) => Promise<boolean>;
  getThemePreferences: () => Promise<{
    accentColor?: string;
    baseColor?: string;
    theme?: "dark" | "light" | "system";
  }>;
  setThemePreference: (theme: "dark" | "light" | "system") => Promise<boolean>;
  setBaseColor: (baseColor: string) => Promise<boolean>;
  setAccentColor: (accentColor: string) => Promise<boolean>;

  updateBrowser: (payload: BrowserUpdatePayload) => void;
  captureBrowserPage: (
    payload: BrowserCapturePayload,
  ) => Promise<BrowserCaptureResult | null>;
  onBrowserError: (listener: (event: BrowserErrorEvent) => void) => () => void;
  reportBrowserGuestAttached: (payload: BrowserGuestPayload) => void;
  reportBrowserGuestDetached: (payload: BrowserGuestPayload) => void;
  onBrowserCommand: (
    listener: (command: BrowserAgentCommand) => void,
  ) => () => void;
  sendBrowserCommandResult: (payload: BrowserAgentCommandResponse) => void;
  onBrowserAgentActivity: (
    listener: (event: BrowserAgentActivityEvent) => void,
  ) => () => void;

  detectEditors: () => Promise<DetectedEditor[]>;
  openInEditor: (payload: {
    hostId?: string;
    projectPath: string;
    editorId: string;
    /** The project is on this SSH target: open it in the editor's remote mode. */
    sshTarget?: string;
  }) => Promise<boolean>;

  getUpdateStatus: () => Promise<UpdateStatusEvent>;
  checkForUpdates: () => Promise<UpdateStatusEvent>;
  installUpdate: () => Promise<boolean>;
  onUpdateStatus: (listener: (event: UpdateStatusEvent) => void) => () => void;
}

export interface DetectedEditor {
  id: string;
  name: string;
  executable: string;
  isFileExplorer: boolean;
  isTerminal: boolean;
  /** Can open a folder on an SSH host (VS Code's Remote-SSH, Zed's ssh://). */
  supportsRemote?: boolean;
}
