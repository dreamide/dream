import type { ProjectReference } from "@dream/protocol/agent-turn-contract.js";
import type { HostRefusal } from "@dream/protocol/host-verification.js";
import type {
  ModelSpeed,
  ReasoningEffort,
} from "@dream/protocol/model-selection.js";
import type { AiProvider } from "@dream/protocol/provider-capabilities.js";
import type {
  BotMcpServer,
  BotNotification,
  BotPermissionLimit,
  BotRecord,
  BotRun,
  BotSchedule,
  BotScheduleKind,
} from "@dream/protocol/types/bots.js";
import type {
  CheckpointChangeEntry,
  CheckpointChangeStatus,
  CheckpointChangesResponse,
  CheckpointRestoreResponse,
  CheckpointRestoreResult,
  CheckpointDiffResponse as ProtocolCheckpointDiffResponse,
} from "@dream/protocol/types/checkpoints.js";
import type { HostDescriptor } from "@dream/protocol/types/host.js";
import type {
  McpServerConfig,
  McpServerTransport,
} from "@dream/protocol/types/mcp-servers.js";
import type {
  ProjectGitBranchDeleteBlock,
  ProjectGitBranchDeletePreview,
  ProjectGitBranchDeleteResponse,
  ProjectGitBranchEntry,
  ProjectGitBranchesResponse,
  ProjectGitChangeStatus,
  ProjectGitCheckoutResponse,
  ProjectGitCommitMessageResponse,
  ProjectGitCommitResponse,
  ProjectGitCreatePrResponse,
  ProjectGitCreateWorktreeResponse,
  ProjectGitLogCommit,
  ProjectGitLogResponse,
  ProjectGitPullRequest,
  ProjectGitPullRequestDetailsResponse,
  ProjectGitPullResponse,
  ProjectGitPullStrategy,
  ProjectGitPushPreviewCommit,
  ProjectGitPushPreviewResponse,
  ProjectGitPushResponse,
  ProjectGitStatusEntry,
  ProjectGitStatusResponse,
  ProjectGitWorktreeCleanupResponse,
  ProjectGitWorktreeCompareResponse,
  ProjectGitWorktreeInfo,
  ProjectGitWorktreeMergeResponse,
  ProjectGitWorktreesResponse,
  ProjectGitDiffResponse as ProtocolProjectGitDiffResponse,
} from "@dream/protocol/types/project-git.js";
import type {
  AgentCommand,
  ProviderCommandsResponse,
  ProviderSkill,
  ProviderSkillScope,
  ProviderSkillsResponse,
} from "@dream/protocol/types/providers.js";
import type { RemoteAccessStatus } from "@dream/protocol/types/remote-access.js";
import type {
  TerminalDataEvent,
  TerminalOutputAcknowledgment,
  TerminalOutputDiagnostics,
  TerminalShellOption,
  TerminalStatusEvent,
} from "@dream/protocol/types/terminals.js";
import type { FileDiffMetadata } from "@pierre/diffs/react";
import type { UIMessage } from "ai";
import type { AppLocale } from "@/i18n/config";
import type { SparklesPaletteName } from "@/lib/sparkles-palettes";

export type {
  AgentCommand,
  BotMcpServer,
  BotNotification,
  BotPermissionLimit,
  BotRecord,
  BotRun,
  BotSchedule,
  BotScheduleKind,
  CheckpointChangeEntry,
  CheckpointChangeStatus,
  CheckpointChangesResponse,
  CheckpointRestoreResponse,
  CheckpointRestoreResult,
  HostDescriptor,
  McpServerConfig,
  McpServerTransport,
  ProjectGitBranchDeleteBlock,
  ProjectGitBranchDeletePreview,
  ProjectGitBranchDeleteResponse,
  ProjectGitBranchEntry,
  ProjectGitBranchesResponse,
  ProjectGitChangeStatus,
  ProjectGitCheckoutResponse,
  ProjectGitCommitMessageResponse,
  ProjectGitCommitResponse,
  ProjectGitCreatePrResponse,
  ProjectGitCreateWorktreeResponse,
  ProjectGitLogCommit,
  ProjectGitLogResponse,
  ProjectGitPullRequest,
  ProjectGitPullRequestDetailsResponse,
  ProjectGitPullResponse,
  ProjectGitPullStrategy,
  ProjectGitPushPreviewCommit,
  ProjectGitPushPreviewResponse,
  ProjectGitPushResponse,
  ProjectGitStatusEntry,
  ProjectGitStatusResponse,
  ProjectGitWorktreeCleanupResponse,
  ProjectGitWorktreeCompareResponse,
  ProjectGitWorktreeInfo,
  ProjectGitWorktreeMergeResponse,
  ProjectGitWorktreesResponse,
  ProviderCommandsResponse,
  ProviderSkill,
  ProviderSkillScope,
  ProviderSkillsResponse,
  TerminalDataEvent,
  TerminalOutputAcknowledgment,
  TerminalOutputDiagnostics,
  TerminalShellOption,
  TerminalStatusEvent,
};

/** A file's diff, parsed by `@pierre/diffs`. */
export type ProjectGitDiffResponse =
  ProtocolProjectGitDiffResponse<FileDiffMetadata>;
/** A file's change since a checkpoint, parsed by `@pierre/diffs`. */
export type CheckpointDiffResponse =
  ProtocolCheckpointDiffResponse<FileDiffMetadata>;

export type {
  AiProvider,
  HostRefusal,
  ModelSpeed,
  ProjectReference,
  ReasoningEffort,
};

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

export type BotPanelView = "botActivity" | "botSchedules" | "botMemory";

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

/** One way this client reaches a host. */
export type HostRoute =
  /** The host inside this app. */
  | { id: string; kind: "local" }
  /** An SSH host from Settings, by its id there. */
  | { id: string; kind: "ssh"; sshHostId: string }
  /** Outbound E2EE Dream Relay route. */
  | {
      id: string;
      kind: "relay";
      relayUrl: string;
      machineId: string;
      publicKey?: string | null;
      fingerprint?: string | null;
    }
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
 * (@dream/desktop-shared/routes-to-dial.js).
 */
export type DialRoute =
  | { id: string; kind: "ssh"; target: string }
  | {
      id: string;
      kind: "relay";
      relayUrl: string;
      machineId: string;
      publicKey?: string | null;
      fingerprint?: string | null;
    }
  | { id: string; kind: "https"; origin: string; credentialId: string };

export interface RelayUserInfo {
  id: string;
  email: string;
  name: string;
}

export interface RelayAccountState {
  signedIn: boolean;
  relayUrl: string;
  user: RelayUserInfo | null;
}

export interface RelayMachineInfo {
  id: string;
  userId: string;
  name: string;
  platform: string;
  publicKey: string;
  fingerprint: string;
  version: string | null;
  lastSeenAt: string;
  createdAt: string;
  online: boolean;
}

/** Connecting one connection id: its routes to dial and its pinned host. */
export interface HostConnectRequest {
  hostId: string;
  routes: DialRoute[];
  expectedIdentity: { hostId: string; fingerprint: string | null } | null;
}

/**
 * A host this client has verified (@dream/desktop-shared/host-connections.js):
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

export type CheckpointRestoreMode = "merge" | "overwrite";

export type ProjectGitPulledResponse = Extract<
  ProjectGitPullResponse,
  { status?: "pulled" }
>;

export type ProjectGitCreatePrNextStep =
  | "create"
  | "push-create"
  | "commit-push-create";

export interface StartTerminalPayload {
  /** The terminal session (one project can have several). */
  sessionId: string;
  cwd: string;
  command?: string;
  shellPath?: string;
  strictCwd?: boolean;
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
  relayGetAccount?: () => Promise<RelayAccountState>;
  relayLogin?: (payload: {
    relayUrl?: string;
    email: string;
    password: string;
    mode?: "login" | "register";
    name?: string;
  }) => Promise<RelayAccountState>;
  relayLogout?: () => Promise<RelayAccountState>;
  relayListMachines?: () => Promise<{
    relayUrl: string;
    machines: RelayMachineInfo[];
  }>;
  relayEnableThisMachine?: (payload?: {
    name?: string;
  }) => Promise<RemoteAccessStatus>;
  relayDisableThisMachine?: () => Promise<RemoteAccessStatus>;
  relayRenameMachine?: (
    machineId: string,
    name: string,
  ) => Promise<RelayMachineInfo>;
  relayDeleteMachine?: (machineId: string) => Promise<boolean>;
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
