import type { applicationPreferences } from "@dream/desktop-shared/application-preferences.js";
import type { ThemePreferences } from "@dream/desktop-shared/theme-preferences.js";
import type {
  PersistedWorkspace,
  WorkspaceChanges,
} from "@dream/desktop-shared/workspace.js";
import type { ProjectReference } from "@dream/protocol/agent-turn-contract.js";
import type { HostRefusal } from "@dream/protocol/host-verification.js";
import type {
  ModelSpeed,
  ReasoningEffort,
} from "@dream/protocol/model-selection.js";
import type { AiProvider } from "@dream/protocol/provider-capabilities.js";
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
import type {
  TerminalDataEvent,
  TerminalOutputAcknowledgment,
  TerminalOutputDiagnostics,
  TerminalShellOption,
  TerminalStatusEvent,
} from "@dream/protocol/types/terminals.js";
import type { FileDiffMetadata } from "@pierre/diffs/react";

export type {
  AgentCommand,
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
  AccentColor,
  AppSettings,
  AppView,
  BaseColor,
  BrowserTabState,
  ChatBranchPoint,
  ChatConfig,
  ChatPermissionMode,
  ChatSortOrder,
  GitPanelTab,
  PanelSizes,
  PanelVisibility,
  PersistedIdeState,
  PersistedWorkspace,
  PersistedWorkspaceProject,
  ProjectConfig,
  ProjectIconInfo,
  ProjectStandaloneInfo,
  ProjectUiState,
  ProjectWorktreeInfo,
  RightPanelView,
  SavedPrompt,
  StashItem,
  WorkspaceChanges,
} from "@dream/desktop-shared/workspace.js";
export type {
  AiProvider,
  HostRefusal,
  ModelSpeed,
  ProjectReference,
  ReasoningEffort,
};

export type HostConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "failed";

export interface BrowserErrorEvent {
  projectId?: string;
  tabId?: string;
  code: number | string;
  description: string;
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

/** How a Local Host runs: in its own process, or inside the app. */
export type HomeHostMode = "detached" | "in-process";

export type LocalHostAction =
  | "automatic"
  | "logs"
  | "tail"
  | "restart"
  | "start"
  | "stop";

/** The Host on this computer (packages/host-manager/src/control.js). */
export type HostWorkload = {
  clients: number;
  terminals: number;
  turns: number;
  schedules: number;
};

export type LocalHostStatus = {
  /** Whether it starts with Dream. */
  automatic: boolean;
  problem?: string | null;
  log?: string;
  logPath?: string;
  database?: string;
  dataDirectory?: string;
} & (
  | { running: false }
  | {
      running: true;
      /** Started outside Dream, which cannot stop it. */
      external: boolean;
      pid: number;
      port: number;
      protocol?: number;
      startedAt?: string;
      remote?: string;
      remotePort?: number;
      remoteOrigin?: string;
      idleTimeout?: number;
      workload?: HostWorkload;
      stale?: "protocol" | "version" | "code" | "unknown" | null;
      bundledVersion: string;
      version?: string | null;
    }
);

export type SavedHost = { origin: string; name: string; enabled: boolean };
export type HostDestination = Pick<SavedHost, "origin" | "name"> & {
  editing?: string;
  adding?: boolean;
};

export type ApplicationPreferences = ReturnType<typeof applicationPreferences>;

export type HostConnectionResult = {
  application?: ApplicationPreferences;
  themePreferences?: ThemePreferences;
  hosts?: SavedHost[];
  origin?: string | null;
  apiSessionToken?: string;
  switched?: boolean;
  retry?: HostDestination;
  cancellable?: boolean;
  confirmStop?: boolean;
  workload?: HostWorkload;
  message?: string;
  connected?: boolean;
  cancelled?: boolean;
  needsCode?: boolean;
  replacement?: { hostId: string; fingerprint: string };
};

export interface DesktopApi {
  isElectron: true;
  isolatedHtml?: boolean;
  apiSessionToken: string;
  externalOrigin?: string | null;
  /** Always refers to this machine, including during External setup. */
  getLocalHostStatus: () => Promise<LocalHostStatus>;
  /** Answers the status after the action. `value` is the automatic setting or the confirmed process ID. */
  controlLocalHost: (
    action: LocalHostAction,
    value?: boolean | number,
  ) => Promise<LocalHostStatus>;
  /** Manage saved Hosts or select a workspace in this window. */
  restartWithHost: (
    choice:
      | { kind: "startup" | "cancel" | "local" | "list" | "ready" | "resume" }
      | { kind: "forget"; origin: string }
      | { kind: "visibility"; origin: string; enabled: boolean }
      | { kind: "rename"; origin: string; name: string }
      | {
          kind: "external";
          origin: string;
          name?: string;
          editing?: string;
          adding?: boolean;
          code?: string;
          replace?: string;
          allowStop?: boolean;
        },
  ) => Promise<HostConnectionResult>;
  hostMode?: HomeHostMode | "setup";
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

  /** The tray shown while the in-process Local Host serves devices. */
  setTrayLabels: (labels: {
    open: string;
    quit: string;
    tooltip: string;
  }) => void;

  windowMinimize: () => Promise<void>;
  windowMaximize: () => Promise<void>;
  windowClose: () => Promise<void>;
  windowReload: () => void;
  onConfirmEditorDrafts: (
    listener: (payload: { requestId: number }) => void,
  ) => () => void;
  answerConfirmEditorDrafts: (
    requestId: number,
    outcome: boolean | "pending" | "saving" | "save-failed",
  ) => void;

  pickProjectDirectory: () => Promise<string | null>;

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
    projectPath: string;
    editorId: string;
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
}
