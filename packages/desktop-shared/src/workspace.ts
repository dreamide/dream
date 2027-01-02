// Workspace values shared by the desktop writer, codec and renderer.
// Keep platform handles and live renderer state on their side of the IPC boundary.
import type { ProjectReference } from "@dream/protocol/agent-turn-contract.js";
import type {
  ChatEntry,
  ProjectEntry,
} from "@dream/protocol/catalog-entries.js";
import type { ChatPermissionMode } from "@dream/protocol/chat-permissions.js";
import type {
  ModelSpeed,
  ReasoningEffort,
} from "@dream/protocol/model-selection.js";
import type { AiProvider } from "@dream/protocol/provider-capabilities.js";
import type { McpServerConfig } from "@dream/protocol/types/mcp-servers.js";
import type { UsageLimitsResponse } from "@dream/protocol/types/providers.js";
import type { FileUIPart, UIMessage } from "ai";
import type { AppLocale } from "./locales.js";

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
export type { ChatPermissionMode, ProjectReference };
export type ChatSortOrder =
  | "recent"
  | "createdDesc"
  | "createdAsc"
  | "titleAsc";

export type { ChatBranchPoint } from "@dream/protocol/catalog-entries.js";
export type ChatConfig = Omit<ChatEntry, "app">;

/** A file attached to a stash item. */
export type StashFile = FileUIPart & { id: string };

export interface StashItem {
  createdAt: string;
  /**
   * Missing when nothing is attached. A file is kept as a data URL; one just
   * added has a blob URL until it is read, and is not saved before then.
   */
  files?: StashFile[];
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

// The desktop refines the catalog's opaque records and adds local layout.
// App metadata stays on the Host and is preserved on partial writes.
export interface ProjectConfig
  extends Omit<ProjectEntry, "icon" | "worktree" | "standalone" | "app"> {
  icon: ProjectIconInfo | null;
  lastUsedAt: string | null;
  ui: ProjectUiState;
  worktree: ProjectWorktreeInfo | null;
  standalone: ProjectStandaloneInfo | null;
}

export interface ProjectIconInfo {
  /** A file in the Project, or a `data:` URL when `source` is "custom". A
   *  Bot's "glyph" icon keeps the name of a built-in icon here. */
  path: string;
  mimeType: string;
  source: string;
  mtimeMs: number;
  /** A glyph's color, `#rrggbb`; without one it takes the text color. */
  color?: string;
}

export type ProjectStandaloneInfo =
  | { kind: typeof import("./views.js").BOT_KIND; createdAt: string }
  | { kind: typeof import("./views.js").IMAGE_KIND; createdAt: string }
  | {
      /** A standalone chat's Project, in the Chats view. */
      kind: "chat";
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

export type RightPanelView =
  | "git"
  | "browser"
  | "explorer"
  | "terminal"
  | "stash";

/** A tab of the Git right-panel view. */
export type GitPanelTab = "changes" | "log";

/** The surface to show when no Project is selected. */
export type AppView = "code" | "imagine" | "bots";

export interface ProjectUiState {
  activeChatId: string | null;
  openChatIds: string[];
  chatColumnWidths: Record<string, number>;
  chatHistoryPanelOpen: boolean;
  changesDiffWordWrap: boolean;
  fileEditorWordWrap: boolean;
  /**
   * Whether split chats are open: more than one of `openChatIds`. A saved
   * key that older versions read, so it keeps its name.
   */
  multiChat: boolean;
  panelSizes: PanelSizes;
  rightPanelOpen: boolean;
  rightPanelView: RightPanelView;
  stashItems: StashItem[];
}

/** One client's workspace row for a project on some host. */
export interface PersistedWorkspaceProject {
  /** Legacy SQL key, scoped to the selected workspace database. */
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
 * renderer merges it with the selected catalog and decodes the result.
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
  /** Last known plan limits in this Host's workspace. */
  planUsage: Partial<Record<AiProvider, UsageLimitsResponse>>;
  projects: ProjectConfig[];
  closedProjects: ProjectConfig[];
  activeProjectId: string | null;
  appView: AppView;
  /** Every saved prompt in the app, in the order Settings > Prompts lists them. */
  savedPrompts: SavedPrompt[];
  activeBrowserTabIdByProject: Record<string, string | null>;
  browserTabsByProject: Record<string, BrowserTabState[]>;
  settings: AppSettings;
  chats: ChatConfig[];
  chatSort: ChatSortOrder;
  messagesByChatId: Record<string, UIMessage[]>;
}

export interface BrowserTabState {
  canGoBack: boolean;
  canGoForward: boolean;
  id: string;
  title: string;
  url: string;
  zoomFactor?: number;
}
