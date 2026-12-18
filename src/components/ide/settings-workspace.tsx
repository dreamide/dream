import {
  Archive,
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
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useEffect, useMemo, useState } from "react";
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
import {
  DialogClose,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { terminalClient } from "@/lib/terminal-client";
import { ACCENT_COLORS, BASE_COLORS, useUiStore } from "@/lib/ui-store";
import { cn } from "@/lib/utils";
import type { AccentColor, BaseColor, TerminalShellOption } from "@/types/ide";
import packageJson from "../../../package.json";
import { MachineSwitcher } from "./header/machine-switcher";
import { HeaderUpdateButton } from "./header/update-button";
import { useIdeStore } from "./ide-store";
import { playNotificationSound } from "./notification-sound";
import { isProjectOnHost } from "./project-kind";
import { SavedPromptsSettingsSection } from "./saved-prompts/saved-prompts-settings-section";
import {
  formatDeletedDate,
  McpIcon,
  SettingsControlRow,
  SettingsGroup,
  SettingsSwitchRow,
} from "./settings";
import { ConnectionsSettings } from "./settings/connections-settings";
import { KeyboardShortcutsSection } from "./settings/keyboard-shortcuts-section";
import { McpServersSection } from "./settings/mcp-servers-section";
import { ProviderPreferences } from "./settings/provider-preferences";
import { SettingsVersionButton } from "./settings/settings-version-button";
import { SkillsSettingsSection } from "./skills/skills-settings-section";
import { HostAwayNotice, useHostAway } from "./ssh/host-away-notice";
import { useHostChoices } from "./ssh/use-host-choices";
import { standaloneProjectsEmptiedBy } from "./store/workspace-document";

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
  const [selectedHostId, setSettingsHostId] = useState(
    () => useIdeStore.getState().activeHostId,
  );
  // Removing a connection in Settings also removes it from the switcher.
  const hostChoices = useHostChoices();
  const selectedHost = hostChoices.find((host) => host.id === selectedHostId);
  const settingsHostId = selectedHost?.id ?? LOCAL_HOST_ID;
  const away = useHostAway({ hostId: settingsHostId });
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
  const settingsSection = useIdeStore((s) => s.settingsSection);
  const localOnly =
    settingsSection === "appearance" ||
    settingsSection === "shortcuts" ||
    settingsSection === "connections";
  const showAway = away && !localOnly && settingsSection !== "prompts";
  const chats = useIdeStore((s) => s.chats);
  const projects = useIdeStore((s) => s.projects);
  const closedProjects = useIdeStore((s) => s.closedProjects);

  const setSettings = useIdeStore((s) => s.setSettings);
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
  }, [setSettings]);

  const selectedTerminalShell =
    findTerminalShellOption(terminalShellOptions, settings.shellPath) ??
    terminalShellOptions[0] ??
    null;

  const projectsById = useMemo(
    () =>
      new Map(
        [...projects, ...closedProjects]
          .filter((project) => isProjectOnHost(project, settingsHostId))
          .map((project) => [project.id, project]),
      ),
    [closedProjects, projects, settingsHostId],
  );
  const deletedChats = useMemo(
    () =>
      [...chats]
        .filter(
          (chat) => chat.deletedAt !== null && projectsById.has(chat.projectId),
        )
        .sort(
          (left, right) =>
            Date.parse(right.deletedAt ?? "") -
            Date.parse(left.deletedAt ?? ""),
        ),
    [chats, projectsById],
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
    archiveInactiveChats(new Set(projectsById.keys()));
  };

  const sections = [
    { id: "appearance", icon: Settings, label: commonT("general") },
    { id: "providers", icon: Bot, label: commonT("providers") },
    { id: "shortcuts", icon: Keyboard, label: shortcutsT("title") },
    { id: "prompts", icon: MessageSquareText, label: promptsT("title") },
    { id: "skills", icon: Package, label: skillsT("title") },
    { id: "mcp", icon: McpIcon, label: settingsT("mcpServers") },
    { id: "connections", icon: Server, label: settingsT("connections") },
    { id: "chats", icon: Archive, label: settingsT("archivedChats") },
  ] as const;

  return (
    <DialogContent className="flex h-[min(86dvh,48rem)] flex-col gap-0 overflow-hidden bg-surface-50 p-0 text-foreground sm:max-w-[min(92vw,66rem)] dark:bg-surface-900">
      <header className="flex shrink-0 items-center gap-2 py-3 pr-3 pl-5">
        <DialogTitle className="mr-auto truncate text-base">
          {commonT("settings")}
        </DialogTitle>
        <HeaderUpdateButton />
        <MachineSwitcher
          selection={{ hostId: settingsHostId, onChange: setSettingsHostId }}
        />
        <DialogClose
          aria-label={commonT("close")}
          render={<Button size="icon-sm" variant="ghost" />}
        >
          <X />
        </DialogClose>
      </header>

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav
          aria-label={commonT("settings")}
          className="flex shrink-0 items-center gap-1 overflow-auto p-2 md:w-56 md:flex-col md:items-stretch md:p-3"
        >
          {sections.map(({ id, icon: Icon, label }) =>
            id === "connections" && platform.kind !== "desktop" ? null : (
              <button
                key={id}
                aria-current={settingsSection === id ? "page" : undefined}
                className={cn(
                  "flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-left font-medium text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring max-md:whitespace-nowrap",
                  settingsSection === id
                    ? "bg-surface-200/70 text-foreground dark:bg-surface-800"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                onClick={() => setSettingsSection(id)}
                type="button"
              >
                <Icon className="size-4 shrink-0" />
                {label}
              </button>
            ),
          )}
          {platform.kind === "web" ? (
            <div className="flex shrink-0 items-center gap-2 px-3 text-xs md:mt-auto md:grid md:py-2">
              <span className="font-medium text-foreground text-sm">
                {remoteT("deviceTitle")}
              </span>
              <span className="max-w-72 text-muted-foreground">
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
              "shrink-0 px-3 py-2 font-mono text-muted-foreground text-xs",
              platform.kind === "desktop" && "md:mt-auto",
            )}
          >
            {platform.kind === "desktop" ? (
              <SettingsVersionButton version={appVersion} />
            ) : (
              `v${appVersion}`
            )}
          </div>
        </nav>

        <div className="@container relative min-h-0 min-w-0 flex-1">
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 right-3 left-0 z-10 h-4 bg-linear-to-b from-surface-50 to-transparent md:h-6 dark:from-surface-900"
          />
          <div className="h-full overflow-y-auto" key={settingsSection}>
            <div
              className={cn(
                "p-4 md:p-6",
                settingsSection === "skills"
                  ? "flex h-full min-h-[32rem] flex-col"
                  : "space-y-4",
              )}
            >
              {localOnly && settingsHostId !== LOCAL_HOST_ID ? (
                <span className="inline-flex items-center gap-1.5 text-muted-foreground text-xs">
                  <Monitor className="size-3.5" />
                  {settingsT("localOnly")}
                </span>
              ) : null}
              {showAway ? <HostAwayNotice away={away} /> : null}
              {settingsSection === "appearance" ? (
                <div className="space-y-8">
                  <SettingsGroup label={commonT("general")}>
                    <SettingsControlRow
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
                        <SelectTrigger className="w-full">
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
                          className="w-full"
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
                      description={themeT("accentColorDescription")}
                      label={themeT("accentColor")}
                    >
                      <div className="grid grid-cols-6 gap-2 @min-[22rem]:grid-cols-9">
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

              {settingsSection === "shortcuts" ? (
                <KeyboardShortcutsSection />
              ) : null}

              {settingsSection === "providers" && !away ? (
                <ProviderPreferences
                  key={settingsHostId}
                  hostId={settingsHostId}
                  homeLabel={platform.homeLabel}
                />
              ) : null}

              {settingsSection === "mcp" && !away ? (
                <McpServersSection
                  hostId={settingsHostId}
                  onHostChange={setSettingsHostId}
                />
              ) : null}

              {settingsSection === "prompts" ? (
                <SavedPromptsSettingsSection
                  key={settingsHostId}
                  skillHostId={away ? null : settingsHostId}
                />
              ) : null}

              {settingsSection === "skills" && !away ? (
                <SkillsSettingsSection
                  key={settingsHostId}
                  hostId={settingsHostId}
                />
              ) : null}

              {settingsSection === "connections" &&
              platform.kind === "desktop" ? (
                <ConnectionsSettings appVersion={appVersion} />
              ) : null}

              {settingsSection === "chats" && !away ? (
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
                      controlClassName="@2xl:w-auto"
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
                          {hostChoices.length > 0 && (
                            <span className="max-w-36 truncate">
                              · {selectedHost?.label ?? platform.homeLabel}
                            </span>
                          )}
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
    </DialogContent>
  );
};
