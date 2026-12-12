import {
  Archive,
  ArrowLeft,
  Bot,
  Keyboard,
  MessageSquareText,
  Monitor,
  Moon,
  Package,
  RotateCcw,
  Server,
  Settings,
  Sun,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import {
  type CSSProperties,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { APP_LOCALES, type AppLocale, LOCALE_LABELS } from "@/i18n/config";
import { forgetHomeConnection } from "@/lib/connections/forget";
import { getClientPlatform } from "@/lib/connections/platform";
import { webRelay } from "@/lib/connections/relay-web";
import { getModelOptionsForProvider } from "@/lib/ide-defaults";
import { terminalClient } from "@/lib/terminal-client";
import { ACCENT_COLORS, BASE_COLORS, useUiStore } from "@/lib/ui-store";
import { cn } from "@/lib/utils";
import type {
  AccentColor,
  AiProvider,
  BaseColor,
  TerminalShellOption,
} from "@/types/ide";
import packageJson from "../../../package.json";
import { PERMISSION_MODE_OPTIONS } from "./chat/permission-selector";
import { HeaderUpdateButton } from "./header/update-button";
import { WindowControls } from "./header/window-controls";
import { useIdeStore } from "./ide-store";
import { ALL_PROVIDERS } from "./ide-types";
import { playNotificationSound } from "./notification-sound";
import { SavedPromptsSettingsSection } from "./saved-prompts/saved-prompts-settings-section";
import {
  formatDeletedDate,
  McpIcon,
  McpServersSection,
  ModelSelectionControl,
  SettingsControlRow,
  SettingsGroup,
  SettingsSwitchRow,
} from "./settings";
import { KeyboardShortcutsSection } from "./settings/keyboard-shortcuts-section";
import { ProviderSettingsCard } from "./settings/provider-settings-card";
import { SettingsVersionButton } from "./settings/settings-version-button";
import { SharingAccessSection } from "./settings/sharing-access-section";
import { SkillsSettingsSection } from "./skills/skills-settings-section";
import { SshHostsSettingsSection } from "./ssh/ssh-hosts-settings-section";
import { standaloneProjectsEmptiedBy } from "./store/workspace-document";
import { WORKSPACE_VIEWPORT_BACKGROUND } from "./workspace";

const getAccentColorSwatch = (color: AccentColor) =>
  color === "black-white"
    ? "linear-gradient(135deg, var(--foreground) 0 50%, var(--background) 50% 100%)"
    : `var(--color-${color}-500)`;

const BASE_COLOR_SWATCHES: Record<BaseColor, string> = {
  gray: "oklch(0.551 0.027 264.364)",
  neutral: "oklch(0.556 0 0)",
  slate: "oklch(0.554 0.046 257.417)",
  stone: "oklch(0.553 0.013 58.071)",
  zinc: "oklch(0.552 0.016 285.938)",
};

const getBaseColorSwatch = (color: BaseColor) => BASE_COLOR_SWATCHES[color];
const appVersion = packageJson.version;
// Matches the chat transcript's top fade (see chat-panel.tsx).
const SETTINGS_CONTENT_TOP_FADE_STYLE: CSSProperties = {
  background: `linear-gradient(to bottom, ${WORKSPACE_VIEWPORT_BACKGROUND} 0%, transparent 100%)`,
  height: 24,
};

const getShellExecutableName = (value: string) => {
  const match = value.trim().match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/);
  const command = match?.[1] ?? match?.[2] ?? match?.[3] ?? "";
  return command.split(/[\\/]/).pop()?.toLowerCase() ?? "";
};

const findTerminalShellOption = (
  options: TerminalShellOption[],
  shellPath: string,
) => {
  const exactMatch = options.find((option) => option.shellPath === shellPath);
  if (exactMatch || !shellPath) {
    return exactMatch ?? null;
  }

  const configuredExecutable = getShellExecutableName(shellPath);
  const executableAliases = [
    new Set(["powershell", "powershell.exe"]),
    new Set(["pwsh", "pwsh.exe"]),
  ];

  return (
    options.find((option) => {
      const optionExecutable = getShellExecutableName(option.shellPath);
      if (
        executableAliases.some(
          (aliases) =>
            aliases.has(configuredExecutable) && aliases.has(optionExecutable),
        )
      ) {
        return true;
      }

      return configuredExecutable === optionExecutable;
    }) ?? null
  );
};

export const SettingsWorkspace = () => {
  const chatT = useTranslations("chat");
  const commonT = useTranslations("common");
  const localeT = useTranslations("locale");
  const settingsT = useTranslations("settings");
  const remoteT = useTranslations("remote");
  // A browser client: SSH hosts are the desktop's; signing out is its own.
  const platform = getClientPlatform();
  const [signingOut, setSigningOut] = useState(false);
  const promptsT = useTranslations("savedPrompts");
  const skillsT = useTranslations("skills");
  const shortcutsT = useTranslations("shortcuts");
  const themeT = useTranslations("theme");
  const uiT = useTranslations("ui");
  const getColorLabel = (color: AccentColor | BaseColor) =>
    uiT(`colors.${color === "black-white" ? "blackWhite" : color}`);
  const settings = useIdeStore((s) => s.settings);
  const settingsOpen = useIdeStore((s) => s.settingsOpen);
  const settingsSection = useIdeStore((s) => s.settingsSection);
  const isMacOs = useIdeStore((s) => s.isMacOs);
  const isElectron = useIdeStore((s) => s.isElectron);
  const providerModels = useIdeStore((s) => s.providerModels);
  const chats = useIdeStore((s) => s.chats);
  const projects = useIdeStore((s) => s.projects);
  const closedProjects = useIdeStore((s) => s.closedProjects);

  const setSettings = useIdeStore((s) => s.setSettings);
  const setSettingsOpen = useIdeStore((s) => s.setSettingsOpen);
  const setSettingsSection = useIdeStore((s) => s.setSettingsSection);
  const archiveInactiveChats = useIdeStore((s) => s.archiveInactiveChats);
  const permanentlyDeleteChats = useIdeStore((s) => s.permanentlyDeleteChats);
  const restoreChats = useIdeStore((s) => s.restoreChats);

  const accentColor = useUiStore((s) => s.accentColor);
  const baseColor = useUiStore((s) => s.baseColor);
  const setAccentColor = useUiStore((s) => s.setAccentColor);
  const setBaseColor = useUiStore((s) => s.setBaseColor);
  const { setTheme, theme } = useTheme();
  const [themeMounted, setThemeMounted] = useState(false);
  const workspaceRef = useRef<HTMLElement>(null);

  // Escape exits settings, unless it was meant for a nested overlay (dialogs,
  // selects and menus portal outside this workspace and handle it themselves).
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      const target = event.target;
      const workspace = workspaceRef.current;
      if (
        target instanceof Node &&
        target !== document.body &&
        !workspace?.contains(target)
      ) {
        return;
      }
      setSettingsOpen(false);
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [setSettingsOpen]);

  const [terminalShellOptions, setTerminalShellOptions] = useState<
    TerminalShellOption[]
  >([]);
  const [selectedDeletedChatIds, setSelectedDeletedChatIds] = useState<
    string[]
  >([]);

  useEffect(() => {
    setThemeMounted(true);
  }, []);

  useEffect(() => {
    if (!settingsOpen) {
      return;
    }

    let cancelled = false;

    const loadTerminalShells = async () => {
      const shells = await terminalClient.detectShells();
      if (!cancelled) {
        setTerminalShellOptions(shells);
        setSettings((previous) => {
          const matchedShell = findTerminalShellOption(
            shells,
            previous.shellPath,
          );
          const normalizedShellPath =
            matchedShell?.shellPath ?? shells[0]?.shellPath;
          if (
            !previous.shellPath ||
            !normalizedShellPath ||
            normalizedShellPath === previous.shellPath
          ) {
            return previous;
          }

          return {
            ...previous,
            shellPath: normalizedShellPath,
          };
        });
      }
    };

    void loadTerminalShells();

    return () => {
      cancelled = true;
    };
  }, [setSettings, settingsOpen]);

  const selectedTerminalShell =
    findTerminalShellOption(terminalShellOptions, settings.shellPath) ??
    terminalShellOptions[0] ??
    null;

  // The model tab chosen on each card that groups its models, kept while
  // other sections are shown.
  const [providerModelGroups, setProviderModelGroups] = useState<
    Partial<Record<AiProvider, string>>
  >({});

  const groupedDefaultModelOptions = useMemo(
    () =>
      ALL_PROVIDERS.map((provider) => ({
        models: getModelOptionsForProvider(
          provider,
          settings,
          providerModels[provider].models,
        ),
        provider,
      })).filter((group) => group.models.length > 0),
    [providerModels, settings],
  );

  // Settling keeps the defaults on a picked model, but as they were spelt
  // ("Opus"), while the options carry normalized ids ("opus"); so a default
  // can still match no option here.
  const selectedDefaultModel = useMemo(() => {
    const enabledModelIds = groupedDefaultModelOptions.flatMap((group) =>
      group.models.map((model) => model.id),
    );

    if (enabledModelIds.includes(settings.defaultModel)) {
      return settings.defaultModel;
    }

    return enabledModelIds[0] ?? "";
  }, [groupedDefaultModelOptions, settings.defaultModel]);
  const selectedGitGenerationModel = useMemo(() => {
    const enabledModelIds = groupedDefaultModelOptions.flatMap((group) =>
      group.models.map((model) => model.id),
    );

    if (enabledModelIds.includes(settings.defaultGitGenerationModel)) {
      return settings.defaultGitGenerationModel;
    }

    if (enabledModelIds.includes(settings.defaultModel)) {
      return settings.defaultModel;
    }

    return enabledModelIds[0] ?? "";
  }, [
    groupedDefaultModelOptions,
    settings.defaultGitGenerationModel,
    settings.defaultModel,
  ]);

  const selectedPermissionOption =
    PERMISSION_MODE_OPTIONS.find(
      (option) => option.value === settings.defaultPermissionMode,
    ) ?? PERMISSION_MODE_OPTIONS[0];

  const installedProviderCount = ALL_PROVIDERS.filter(
    (provider) => providerModels[provider].installed,
  ).length;
  const projectsById = useMemo(
    () =>
      new Map(
        [...projects, ...closedProjects].map((project) => [
          project.id,
          project,
        ]),
      ),
    [closedProjects, projects],
  );
  const deletedChats = useMemo(
    () =>
      [...chats]
        .filter((chat) => chat.deletedAt !== null)
        .sort(
          (left, right) =>
            Date.parse(right.deletedAt ?? "") -
            Date.parse(left.deletedAt ?? ""),
        ),
    [chats],
  );
  const selectedDeletedChatIdSet = useMemo(
    () => new Set(selectedDeletedChatIds),
    [selectedDeletedChatIds],
  );
  const allDeletedChatsSelected =
    deletedChats.length > 0 &&
    selectedDeletedChatIds.length === deletedChats.length;
  const someDeletedChatsSelected =
    selectedDeletedChatIds.length > 0 && !allDeletedChatsSelected;

  useEffect(() => {
    setSelectedDeletedChatIds((previous) => {
      const deletedChatIds = new Set(deletedChats.map((chat) => chat.id));
      const next = previous.filter((chatId) => deletedChatIds.has(chatId));
      return next.length === previous.length ? previous : next;
    });
  }, [deletedChats]);

  const toggleDeletedChatSelection = (chatId: string, checked: boolean) => {
    setSelectedDeletedChatIds((previous) => {
      if (checked) {
        return previous.includes(chatId) ? previous : [...previous, chatId];
      }

      return previous.filter((id) => id !== chatId);
    });
  };

  const toggleAllDeletedChatSelection = (checked: boolean) => {
    setSelectedDeletedChatIds(
      checked ? deletedChats.map((chat) => chat.id) : [],
    );
  };

  const handleRestoreSelectedChats = () => {
    restoreChats(selectedDeletedChatIds);
    setSelectedDeletedChatIds([]);
  };

  const [confirmingChatDeletion, setConfirmingChatDeletion] = useState(false);
  const deleteSelectedChats = () => {
    permanentlyDeleteChats(selectedDeletedChatIds);
    setSelectedDeletedChatIds([]);
    setConfirmingChatDeletion(false);
  };
  // Deleting a standalone chat's last chat deletes its folder, files
  // included, so that asks first; anything else goes at once.
  const handlePermanentlyDeleteSelectedChats = () => {
    const emptied = standaloneProjectsEmptiedBy(
      { chats, closedProjects, projects },
      new Set(selectedDeletedChatIds),
    );
    if (emptied.length > 0) setConfirmingChatDeletion(true);
    else deleteSelectedChats();
  };
  const handleArchiveInactiveChats = () => {
    archiveInactiveChats();
  };

  return (
    <section
      aria-label={commonT("settings")}
      ref={workspaceRef}
      // No `-webkit-app-region` here: it is inherited, and Chromium does not
      // clip drag regions to a scroll container, so `no-drag` on an ancestor
      // of the scrolling content let content scrolled up under the header
      // cover its drag region.
      className="flex h-full min-h-0 flex-col overflow-hidden bg-surface-50 text-foreground dark:bg-surface-900"
    >
      {/* Settings replaces the app titlebar, so it provides its own drag
          region and window controls. */}
      <header className="flex h-12 shrink-0 flex-row items-center pl-3 [-webkit-app-region:drag]">
        <div className="flex shrink-0 items-center gap-1">
          {isMacOs ? <div className="h-8 w-[5.25rem] shrink-0" /> : null}
          <Button
            className="gap-2 px-3 text-sm [-webkit-app-region:no-drag]"
            onClick={() => setSettingsOpen(false)}
            size="sm"
            type="button"
            variant="outline"
          >
            <ArrowLeft className="size-4" />
            {commonT("back")}
          </Button>
        </div>
        <div className="h-full min-w-0 flex-1" />
        <HeaderUpdateButton />
        {!isMacOs && isElectron ? (
          <WindowControls />
        ) : (
          <div className="w-2 shrink-0" />
        )}
      </header>

      <div className="flex min-h-0 flex-1">
        <nav className="flex w-64 shrink-0 flex-col p-3">
          <h1 className="mb-1 px-3 font-medium text-muted-foreground text-xs">
            {commonT("settings")}
          </h1>
          <div className="space-y-1">
            <button
              className={cn(
                "w-full rounded-md border border-transparent px-3 py-2 text-left font-medium text-sm outline-none transition-colors focus-visible:border-ring",
                settingsSection === "appearance"
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setSettingsSection("appearance")}
              type="button"
            >
              <span className="flex items-center gap-2">
                <Settings className="size-4" />
                {commonT("general")}
              </span>
            </button>
            <button
              className={cn(
                "w-full rounded-md border border-transparent px-3 py-2 text-left font-medium text-sm outline-none transition-colors focus-visible:border-ring",
                settingsSection === "providers"
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setSettingsSection("providers")}
              type="button"
            >
              <span className="flex items-center gap-2">
                <Bot className="size-4" />
                {commonT("providers")}
              </span>
            </button>
            <button
              className={cn(
                "w-full rounded-md border border-transparent px-3 py-2 text-left font-medium text-sm outline-none transition-colors focus-visible:border-ring",
                settingsSection === "shortcuts"
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setSettingsSection("shortcuts")}
              type="button"
            >
              <span className="flex items-center gap-2">
                <Keyboard className="size-4" />
                {shortcutsT("title")}
              </span>
            </button>
            <button
              className={cn(
                "w-full rounded-md border border-transparent px-3 py-2 text-left font-medium text-sm outline-none transition-colors focus-visible:border-ring",
                settingsSection === "prompts"
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setSettingsSection("prompts")}
              type="button"
            >
              <span className="flex items-center gap-2">
                <MessageSquareText className="size-4" />
                {promptsT("title")}
              </span>
            </button>
            <button
              className={cn(
                "w-full rounded-md border border-transparent px-3 py-2 text-left font-medium text-sm outline-none transition-colors focus-visible:border-ring",
                settingsSection === "skills"
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setSettingsSection("skills")}
              type="button"
            >
              <span className="flex items-center gap-2">
                <Package className="size-4" />
                {skillsT("title")}
              </span>
            </button>
            <button
              className={cn(
                "w-full rounded-md border border-transparent px-3 py-2 text-left font-medium text-sm outline-none transition-colors focus-visible:border-ring",
                settingsSection === "mcp"
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setSettingsSection("mcp")}
              type="button"
            >
              <span className="flex items-center gap-2">
                <McpIcon className="size-4" />
                {settingsT("mcpServers")}
              </span>
            </button>
            {/* The hosts this desktop uses, and its own sharing. */}
            {platform.kind === "desktop" ? (
              <button
                className={cn(
                  "w-full rounded-md border border-transparent px-3 py-2 text-left font-medium text-sm outline-none transition-colors focus-visible:border-ring",
                  settingsSection === "connections"
                    ? "font-semibold text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                onClick={() => setSettingsSection("connections")}
                type="button"
              >
                <span className="flex items-center gap-2">
                  <Server className="size-4" />
                  {settingsT("connections")}
                </span>
              </button>
            ) : null}
            <button
              className={cn(
                "w-full rounded-md border border-transparent px-3 py-2 text-left font-medium text-sm outline-none transition-colors focus-visible:border-ring",
                settingsSection === "chats"
                  ? "font-semibold text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => setSettingsSection("chats")}
              type="button"
            >
              <span className="flex items-center gap-2">
                <Archive className="size-4" />
                {settingsT("archivedChats")}
              </span>
            </button>
          </div>
          {platform.kind === "web" ? (
            <div className="mt-auto grid gap-2 px-3 py-2 text-xs">
              <span className="font-medium text-foreground text-sm">
                {remoteT("deviceTitle")}
              </span>
              <span className="text-muted-foreground">
                {remoteT("deviceDescription", { host: platform.homeLabel })}
              </span>
              <Button
                className="w-fit"
                disabled={signingOut}
                onClick={() => {
                  setSigningOut(true);
                  const signOut =
                    platform.webMode === "relay"
                      ? webRelay.lock()
                      : forgetHomeConnection();
                  void signOut
                    .then(() => window.location.replace("/"))
                    .catch(() => setSigningOut(false));
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                {platform.webMode === "relay"
                  ? remoteT("relayLockAction")
                  : remoteT("signOut")}
              </Button>
            </div>
          ) : null}
          <div
            className={cn(
              "px-3 py-2 font-mono text-muted-foreground text-xs",
              platform.kind === "desktop" && "mt-auto",
            )}
          >
            {platform.kind === "desktop" ? (
              <SettingsVersionButton version={appVersion} />
            ) : (
              `v${appVersion}`
            )}
          </div>
        </nav>

        <div className="relative min-h-0 min-w-0 flex-1">
          {/* Same top fade as the chat transcript, so content scrolling
              under the header dissolves instead of cutting off. The right
              inset keeps the scrollbar uncovered. Viewport-fitted sections
              scroll inside their own panes, so they do not need the fade. */}
          {settingsSection === "skills" ? null : (
            <div
              aria-hidden
              className="pointer-events-none absolute top-0 right-3 left-0 z-10"
              style={SETTINGS_CONTENT_TOP_FADE_STYLE}
            />
          )}
          <div className="h-full overflow-y-auto">
            <div
              className={cn(
                "mx-auto w-full max-w-5xl p-3 pt-6",
                settingsSection === "skills"
                  ? "flex h-full min-h-[32rem] flex-col pb-4"
                  : "space-y-4 pb-12",
              )}
            >
              {settingsSection === "appearance" ? (
                <div className="space-y-8">
                  <SettingsGroup label={settingsT("models")}>
                    <SettingsControlRow
                      controlClassName="md:w-[34rem]"
                      description={settingsT(
                        "defaultModelForNewChatsDescription",
                      )}
                      label={settingsT("defaultModelForNewChats")}
                    >
                      <ModelSelectionControl
                        groups={groupedDefaultModelOptions}
                        id="default-model"
                        onChange={(next) =>
                          setSettings((previous) => ({
                            ...previous,
                            defaultModel: next.model,
                            defaultModelSpeed: next.modelSpeed,
                            defaultReasoningEffort: next.reasoningEffort,
                          }))
                        }
                        value={{
                          model: selectedDefaultModel,
                          modelSpeed: settings.defaultModelSpeed,
                          reasoningEffort: settings.defaultReasoningEffort,
                        }}
                      />
                    </SettingsControlRow>

                    <SettingsControlRow
                      controlClassName="w-auto md:w-auto"
                      description={settingsT(
                        "defaultPermissionModeDescription",
                      )}
                      label={settingsT("defaultPermissionMode")}
                    >
                      <Select
                        onValueChange={(value) => {
                          const option = PERMISSION_MODE_OPTIONS.find(
                            (item) => item.value === value,
                          );
                          if (!option) {
                            return;
                          }
                          setSettings((previous) => ({
                            ...previous,
                            defaultPermissionMode: option.value,
                          }));
                        }}
                        value={settings.defaultPermissionMode}
                      >
                        <SelectTrigger
                          className="w-full md:w-48"
                          id="default-permission-mode"
                        >
                          <SelectValue>
                            <span className="flex items-center gap-2">
                              <selectedPermissionOption.icon className="size-4 shrink-0" />
                              {chatT(selectedPermissionOption.label)}
                            </span>
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          {PERMISSION_MODE_OPTIONS.map((option) => (
                            <SelectItem key={option.value} value={option.value}>
                              <span className="flex items-center gap-2">
                                <option.icon className="size-4 shrink-0" />
                                {chatT(option.label)}
                              </span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsControlRow>

                    <SettingsControlRow
                      controlClassName="md:w-[34rem]"
                      description={settingsT(
                        "defaultModelForCommitsDescription",
                      )}
                      label={settingsT("defaultModelForCommits")}
                    >
                      <ModelSelectionControl
                        groups={groupedDefaultModelOptions}
                        id="default-git-generation-model"
                        onChange={(next) =>
                          setSettings((previous) => ({
                            ...previous,
                            defaultGitGenerationModel: next.model,
                            defaultGitGenerationModelSpeed: next.modelSpeed,
                            defaultGitGenerationReasoningEffort:
                              next.reasoningEffort,
                          }))
                        }
                        value={{
                          model: selectedGitGenerationModel,
                          modelSpeed: settings.defaultGitGenerationModelSpeed,
                          reasoningEffort:
                            settings.defaultGitGenerationReasoningEffort,
                        }}
                      />
                    </SettingsControlRow>
                  </SettingsGroup>

                  <SettingsGroup label={commonT("general")}>
                    <SettingsControlRow
                      controlClassName="md:w-[34rem]"
                      description={localeT("description")}
                      label={commonT("language")}
                    >
                      <Select
                        onValueChange={(value) =>
                          setSettings((previous) => ({
                            ...previous,
                            locale: value as AppLocale,
                          }))
                        }
                        value={settings.locale}
                      >
                        <SelectTrigger className="w-full md:w-72">
                          <SelectValue>
                            {LOCALE_LABELS[settings.locale]}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent align="end" alignItemWithTrigger={false}>
                          {APP_LOCALES.map((locale) => (
                            <SelectItem key={locale} value={locale}>
                              {LOCALE_LABELS[locale]}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsControlRow>

                    <SettingsControlRow
                      description={<p>{settingsT("terminalDescription")}</p>}
                      label={commonT("terminal")}
                    >
                      <Select
                        disabled={terminalShellOptions.length === 0}
                        onValueChange={(value) => {
                          if (!value) {
                            return;
                          }

                          setSettings((previous) => ({
                            ...previous,
                            shellPath: value,
                          }));
                        }}
                        value={selectedTerminalShell?.shellPath ?? null}
                      >
                        <SelectTrigger
                          aria-label={settingsT("shellPath")}
                          className="w-full md:w-72"
                        >
                          <SelectValue>
                            {selectedTerminalShell?.label ??
                              settingsT("shellPath")}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent align="end" alignItemWithTrigger={false}>
                          {terminalShellOptions.map((shell) => (
                            <SelectItem key={shell.id} value={shell.shellPath}>
                              {shell.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </SettingsControlRow>
                  </SettingsGroup>

                  <SettingsGroup label={themeT("appearance")}>
                    <SettingsControlRow
                      description={themeT("themeDescription")}
                      label={themeT("theme")}
                    >
                      <ToggleGroup
                        aria-label={themeT("theme")}
                        // Equal columns sized to the widest label.
                        className="inline-grid auto-cols-fr grid-flow-col"
                        onValueChange={(groupValue) => {
                          // Pressing the selected item would clear the group;
                          // a theme must always be chosen, so ignore that.
                          const [value] = groupValue;
                          if (value) {
                            setTheme(value);
                          }
                        }}
                        size="sm"
                        value={[themeMounted ? (theme ?? "dark") : "dark"]}
                      >
                        <ToggleGroupItem value="system">
                          <Monitor />
                          {themeT("system")}
                        </ToggleGroupItem>
                        <ToggleGroupItem value="light">
                          <Sun />
                          {themeT("light")}
                        </ToggleGroupItem>
                        <ToggleGroupItem value="dark">
                          <Moon />
                          {themeT("dark")}
                        </ToggleGroupItem>
                      </ToggleGroup>
                    </SettingsControlRow>

                    <SettingsControlRow
                      controlClassName="md:w-[34rem]"
                      description={themeT("baseColorDescription")}
                      label={themeT("baseColor")}
                    >
                      <div className="flex justify-end gap-2">
                        {BASE_COLORS.map((color) => {
                          const selected = baseColor === color;

                          return (
                            <button
                              aria-label={getColorLabel(color)}
                              aria-pressed={selected}
                              className={cn(
                                "size-6 rounded-full border border-border shadow-xs outline-none transition-all hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                                selected
                                  ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
                                  : "ring-1 ring-transparent",
                              )}
                              key={color}
                              onClick={() => setBaseColor(color)}
                              style={{
                                background: getBaseColorSwatch(color),
                              }}
                              title={getColorLabel(color)}
                              type="button"
                            />
                          );
                        })}
                      </div>
                    </SettingsControlRow>

                    <SettingsControlRow
                      controlClassName="md:w-[34rem]"
                      description={themeT("accentColorDescription")}
                      label={themeT("accentColor")}
                    >
                      <div className="grid grid-cols-9 gap-2">
                        {ACCENT_COLORS.map((color) => {
                          const selected = accentColor === color;

                          return (
                            <button
                              aria-label={getColorLabel(color)}
                              aria-pressed={selected}
                              className={cn(
                                "size-6 rounded-full border border-border shadow-xs outline-none transition-all hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                                selected
                                  ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
                                  : "ring-1 ring-transparent",
                              )}
                              key={color}
                              onClick={() => setAccentColor(color)}
                              style={{
                                background: getAccentColorSwatch(color),
                              }}
                              title={getColorLabel(color)}
                              type="button"
                            />
                          );
                        })}
                      </div>
                    </SettingsControlRow>
                  </SettingsGroup>

                  <SettingsGroup label={settingsT("chatMessages")}>
                    <SettingsSwitchRow
                      checked={settings.showReasoningSummaries}
                      description={settingsT(
                        "showReasoningSummariesDescription",
                      )}
                      label={settingsT("showReasoningSummaries")}
                      onCheckedChange={(checked) =>
                        setSettings((previous) => ({
                          ...previous,
                          showReasoningSummaries: checked,
                        }))
                      }
                    />
                    <SettingsSwitchRow
                      checked={settings.groupToolCalls}
                      description={settingsT("groupToolCallsDescription")}
                      label={settingsT("groupToolCalls")}
                      onCheckedChange={(checked) =>
                        setSettings((previous) => ({
                          ...previous,
                          groupToolCalls: checked,
                        }))
                      }
                    />
                    <SettingsSwitchRow
                      checked={settings.changeCheckpoints}
                      description={settingsT("changeCheckpointsDescription")}
                      label={settingsT("changeCheckpoints")}
                      onCheckedChange={(checked) =>
                        setSettings((previous) => ({
                          ...previous,
                          changeCheckpoints: checked,
                        }))
                      }
                    />
                    <SettingsSwitchRow
                      checked={settings.chatNotifications}
                      description={settingsT("chatNotificationsDescription")}
                      label={settingsT("chatNotifications")}
                      onCheckedChange={(checked) =>
                        setSettings((previous) => ({
                          ...previous,
                          chatNotifications: checked,
                        }))
                      }
                    />
                    <SettingsSwitchRow
                      checked={settings.chatNotificationSound}
                      description={settingsT(
                        "chatNotificationSoundDescription",
                      )}
                      label={settingsT("chatNotificationSound")}
                      onCheckedChange={(checked) => {
                        // Switching it on plays the sound it will make.
                        if (checked) playNotificationSound();
                        setSettings((previous) => ({
                          ...previous,
                          chatNotificationSound: checked,
                        }));
                      }}
                    />
                    <SettingsSwitchRow
                      checked={settings.expandToolCalls}
                      description={settingsT("expandToolCallsDescription")}
                      label={settingsT("expandToolCalls")}
                      onCheckedChange={(checked) =>
                        setSettings((previous) => ({
                          ...previous,
                          expandToolCalls: checked,
                        }))
                      }
                    />
                    <SettingsSwitchRow
                      checked={settings.followAgentBrowser}
                      description={settingsT("followAgentBrowserDescription")}
                      label={settingsT("followAgentBrowser")}
                      onCheckedChange={(checked) =>
                        setSettings((previous) => ({
                          ...previous,
                          followAgentBrowser: checked,
                        }))
                      }
                    />
                  </SettingsGroup>
                </div>
              ) : null}

              {settingsSection === "providers" ? (
                <div className="space-y-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="space-y-1">
                      <h3 className="font-medium text-base">
                        {commonT("providers")}
                      </h3>
                      {providerModels.fetchedAt ? (
                        <p className="text-muted-foreground text-xs">
                          {settingsT("lastChecked", {
                            date: new Date(
                              providerModels.fetchedAt,
                            ).toLocaleString(),
                          })}
                        </p>
                      ) : null}
                    </div>
                  </div>

                  {installedProviderCount === 0 ? (
                    <p className="rounded-md px-3 py-2 text-muted-foreground text-sm">
                      {settingsT("installProviders")}
                    </p>
                  ) : null}

                  <div className="grid gap-3">
                    {ALL_PROVIDERS.map((provider) => (
                      <ProviderSettingsCard
                        key={provider}
                        modelGroup={providerModelGroups[provider]}
                        onModelGroupChange={(group) =>
                          setProviderModelGroups((previous) => ({
                            ...previous,
                            [provider]: group,
                          }))
                        }
                        provider={provider}
                      />
                    ))}
                  </div>
                </div>
              ) : null}

              {settingsSection === "shortcuts" ? (
                <KeyboardShortcutsSection />
              ) : null}

              {settingsSection === "mcp" ? <McpServersSection /> : null}

              {settingsSection === "prompts" ? (
                <SavedPromptsSettingsSection />
              ) : null}

              {settingsSection === "skills" ? <SkillsSettingsSection /> : null}

              {settingsSection === "connections" &&
              platform.kind === "desktop" ? (
                <div className="space-y-8">
                  <SharingAccessSection appVersion={appVersion} />
                  <SshHostsSettingsSection />
                </div>
              ) : null}

              {settingsSection === "chats" ? (
                <div className="space-y-8">
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-1">
                        <h3 className="font-medium text-base">
                          {settingsT("archivedChats")}
                        </h3>
                        <p className="text-muted-foreground text-sm">
                          {settingsT("archivedChatCount", {
                            count: deletedChats.length,
                          })}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          disabled={selectedDeletedChatIds.length === 0}
                          onClick={handleRestoreSelectedChats}
                          type="button"
                          variant="outline"
                        >
                          <RotateCcw className="size-4" />
                          {commonT("restore")}
                        </Button>
                        <Button
                          disabled={selectedDeletedChatIds.length === 0}
                          onClick={handlePermanentlyDeleteSelectedChats}
                          type="button"
                          variant="destructive"
                        >
                          <Trash2 className="size-4" />
                          {commonT("delete")}
                        </Button>
                      </div>
                    </div>

                    <AlertDialog
                      onOpenChange={setConfirmingChatDeletion}
                      open={confirmingChatDeletion}
                    >
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>
                            {settingsT("deleteChatsTitle", {
                              count: selectedDeletedChatIds.length,
                            })}
                          </AlertDialogTitle>
                          <AlertDialogDescription>
                            {settingsT("deleteChatsFilesDescription")}
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>
                            {commonT("cancel")}
                          </AlertDialogCancel>
                          <AlertDialogAction
                            onClick={deleteSelectedChats}
                            variant="destructive"
                          >
                            {commonT("delete")}
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>

                    {deletedChats.length === 0 ? (
                      <div className="flex min-h-[280px] items-center justify-center rounded-md border border-surface-200 dark:border-surface-800">
                        <p className="text-muted-foreground text-sm">
                          {settingsT("noArchivedChats")}
                        </p>
                      </div>
                    ) : (
                      <div className="overflow-hidden rounded-md border border-surface-200 bg-white dark:border-surface-800 dark:bg-surface-950">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead className="w-10">
                                <Checkbox
                                  aria-label={settingsT(
                                    "selectAllArchivedChats",
                                  )}
                                  checked={allDeletedChatsSelected}
                                  indeterminate={someDeletedChatsSelected}
                                  onCheckedChange={(checked) =>
                                    toggleAllDeletedChatSelection(checked)
                                  }
                                />
                              </TableHead>
                              <TableHead>{commonT("chat")}</TableHead>
                              <TableHead>{commonT("project")}</TableHead>
                              <TableHead className="text-right">
                                {commonT("archived")}
                              </TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {deletedChats.map((chat) => {
                              const project = projectsById.get(chat.projectId);
                              const checked = selectedDeletedChatIdSet.has(
                                chat.id,
                              );

                              return (
                                <TableRow key={chat.id}>
                                  <TableCell>
                                    <Checkbox
                                      aria-label={settingsT(
                                        "selectArchivedChat",
                                        {
                                          title: chat.title,
                                        },
                                      )}
                                      checked={checked}
                                      onCheckedChange={(nextChecked) =>
                                        toggleDeletedChatSelection(
                                          chat.id,
                                          nextChecked === true,
                                        )
                                      }
                                    />
                                  </TableCell>
                                  <TableCell className="max-w-[320px] truncate font-medium">
                                    {chat.title}
                                  </TableCell>
                                  <TableCell className="max-w-[280px] truncate text-muted-foreground">
                                    {project?.name ?? commonT("unknownProject")}
                                  </TableCell>
                                  <TableCell className="text-right text-muted-foreground">
                                    {formatDeletedDate(chat.deletedAt ?? "")}
                                  </TableCell>
                                </TableRow>
                              );
                            })}
                          </TableBody>
                        </Table>
                      </div>
                    )}
                  </div>

                  <SettingsGroup>
                    <SettingsControlRow
                      controlClassName="md:w-[34rem]"
                      description={settingsT("archiveInactiveChatsDescription")}
                      label={settingsT("archiveChatsAfterDays")}
                    >
                      <div className="flex w-full flex-col items-end gap-2 sm:flex-row sm:justify-end">
                        <Input
                          aria-label={settingsT("archiveDays")}
                          className="w-20"
                          inputMode="numeric"
                          onBlur={(event) => {
                            if (event.currentTarget.value !== "") {
                              return;
                            }

                            setSettings((previous) => ({
                              ...previous,
                              archiveChatsAfterDays: 30,
                            }));
                          }}
                          onChange={(event) => {
                            const nextValue = event.currentTarget.value;
                            if (!/^\d+$/.test(nextValue)) {
                              return;
                            }

                            setSettings((previous) => ({
                              ...previous,
                              archiveChatsAfterDays: Math.max(
                                1,
                                Number.parseInt(nextValue, 10),
                              ),
                            }));
                          }}
                          pattern="[0-9]*"
                          type="text"
                          value={settings.archiveChatsAfterDays}
                        />
                        <Button
                          onClick={handleArchiveInactiveChats}
                          type="button"
                          variant="outline"
                        >
                          <Archive className="size-4" />
                          {settingsT("archiveNow")}
                        </Button>
                      </div>
                    </SettingsControlRow>
                  </SettingsGroup>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};
