import { CircleArrowUp, SlidersHorizontal } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";
import { isCliUpdateAvailable } from "@/lib/cli-version";
import { getDesktopApi } from "@/lib/electron";
import {
  getDefaultGitGenerationModelSelection,
  getDefaultModelSelection,
  isProviderEnabled,
} from "@/lib/ide-defaults";
import { cn } from "@/lib/utils";
import type { AiProvider } from "@/types/ide";
import { PermissionSelector } from "../chat/permission-selector";
import { useIdeStore } from "../ide-store";
import { ALL_PROVIDERS } from "../ide-types";
import { PROVIDER_PRESENTATION } from "../provider-presentation";
import {
  ModelSelectionControl,
  SettingsControlRow,
  SettingsGroup,
  SettingsSectionHeader,
  SettingsSwitchRow,
} from "../settings";
import { hostModelGroups } from "../store/host-preferences";
import { isCatalogLoaded } from "../store/host-reach";
import { ProviderSettingsCard } from "./provider-settings-card";
import { TerminalShellSelect } from "./terminal-shell-select";

const providerButtonClass = (selected: boolean) =>
  cn(
    "flex shrink-0 items-center gap-2.5 whitespace-nowrap rounded-md px-3 py-2.5 text-left font-medium text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
    selected
      ? "bg-surface-100 text-foreground dark:bg-surface-800"
      : "text-muted-foreground hover:bg-muted hover:text-foreground",
  );

function useProviderPreferences() {
  const local = !getDesktopApi()?.externalOrigin;
  const settings = useIdeStore((s) => s.settings);
  const providerModels = useIdeStore((s) => s.providerModels);
  const loaded = useIdeStore((s) => isCatalogLoaded(s));
  const refresh = useIdeStore((s) => s.refreshProviderModels);
  const setSettings = useIdeStore((s) => s.setSettings);
  useEffect(() => {
    if (loaded) void refresh({});
  }, [loaded, refresh]);
  const groups = useMemo(
    () => hostModelGroups(settings, providerModels, !local),
    [local, providerModels, settings],
  );
  return { groups, providerModels, settings, setSettings };
}

function ModelPreferences({
  groups,
  settings,
  setSettings,
}: ReturnType<typeof useProviderPreferences>) {
  const settingsT = useTranslations("settings");
  const selectedDefaultModel = getDefaultModelSelection(settings).model;
  const selectedGitGenerationModel =
    getDefaultGitGenerationModelSelection(settings).model;

  return (
    <SettingsGroup label={settingsT("models")}>
      <SettingsControlRow
        controlClassName="@2xl:w-3/5"
        description={settingsT("defaultModelForNewChatsDescription")}
        label={settingsT("defaultModelForNewChats")}
      >
        <ModelSelectionControl
          groups={groups}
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
        controlClassName="w-auto @2xl:w-auto"
        description={settingsT("defaultPermissionModeDescription")}
        label={settingsT("defaultPermissionMode")}
      >
        <PermissionSelector
          fieldId="default-permission-mode"
          value={settings.defaultPermissionMode}
          onChange={(defaultPermissionMode) =>
            setSettings((previous) => ({
              ...previous,
              defaultPermissionMode,
            }))
          }
        />
      </SettingsControlRow>

      <SettingsControlRow
        controlClassName="@2xl:w-3/5"
        description={settingsT("defaultModelForCommitsDescription")}
        label={settingsT("defaultModelForCommits")}
      >
        <ModelSelectionControl
          groups={groups}
          id="default-git-generation-model"
          onChange={(next) =>
            setSettings((previous) => ({
              ...previous,
              defaultGitGenerationModel: next.model,
              defaultGitGenerationModelSpeed: next.modelSpeed,
              defaultGitGenerationReasoningEffort: next.reasoningEffort,
            }))
          }
          value={{
            model: selectedGitGenerationModel,
            modelSpeed: settings.defaultGitGenerationModelSpeed,
            reasoningEffort: settings.defaultGitGenerationReasoningEffort,
          }}
        />
      </SettingsControlRow>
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
    </SettingsGroup>
  );
}

export function ProviderPreferences() {
  const commonT = useTranslations("common");
  const settingsT = useTranslations("settings");
  const uiT = useTranslations("ui");
  const latestVersions = useIdeStore((s) => s.cliLatestVersions);
  const upgrading = useIdeStore((s) => s.cliUpgrades);
  const upgradeCli = useIdeStore((s) => s.upgradeCli);
  const preferences = useProviderPreferences();
  const { groups, providerModels, settings, setSettings } = preferences;
  const [provider, setProvider] = useState<AiProvider | "defaults">(
    () =>
      groups.find((group) => group.installed)?.provider ??
      ALL_PROVIDERS.find(
        (id) => providerModels[id].installed && isProviderEnabled(id, settings),
      ) ??
      groups[0]?.provider ??
      ALL_PROVIDERS[0],
  );
  const [providerModelGroups, setProviderModelGroups] = useState<
    Partial<Record<AiProvider, string>>
  >({});
  const installedProviderCount = ALL_PROVIDERS.filter(
    (provider) => providerModels[provider].installed,
  ).length;

  const updates = ALL_PROVIDERS.filter(
    (id) =>
      providerModels[id].installed &&
      isProviderEnabled(id, settings) &&
      isCliUpdateAvailable(providerModels[id].version, latestVersions[id]),
  );
  const pendingUpdates = updates.filter((id) => !upgrading[id]);

  const handleUpgrade = async (provider: AiProvider) => {
    const { runtimeLabel } = PROVIDER_PRESENTATION[provider];
    const result = await upgradeCli(provider);
    if (result.status === "updated") {
      toast.success(
        result.version
          ? uiT("cliUpdated", { cli: runtimeLabel, version: result.version })
          : uiT("cliUpdatedNoVersion", { cli: runtimeLabel }),
      );
    } else if (result.status === "unchanged") {
      toast.warning(uiT("cliUpdateUnchanged", { cli: runtimeLabel }));
    } else {
      toast.error(uiT("cliUpdateFailed", { cli: runtimeLabel }), {
        description: (
          <span className="whitespace-pre-line font-mono text-xs">
            {result.error}
          </span>
        ),
      });
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      <SettingsSectionHeader
        title={commonT("providers")}
        description={settingsT("hostLogin")}
        detail={
          providerModels.fetchedAt
            ? settingsT("lastChecked", {
                date: new Date(providerModels.fetchedAt).toLocaleString(),
              })
            : undefined
        }
      >
        {updates.length > 0 && (
          <Button
            disabled={pendingUpdates.length === 0}
            onClick={() => {
              for (const id of pendingUpdates) void handleUpgrade(id);
            }}
            size="sm"
            type="button"
            variant="accent-subtle"
          >
            {pendingUpdates.length === 0 ? (
              <Spinner />
            ) : (
              <CircleArrowUp aria-hidden="true" />
            )}
            {uiT("cliUpdateAll")}
          </Button>
        )}
      </SettingsSectionHeader>

      {installedProviderCount === 0 &&
      !ALL_PROVIDERS.some((id) => providerModels[id].loading) ? (
        <p className="rounded-md px-3 py-2 text-muted-foreground text-sm">
          {settingsT("installProviders")}
        </p>
      ) : null}

      <div className="flex min-h-64 flex-1 flex-col overflow-hidden rounded-xl border border-surface-200 bg-white @md:flex-row dark:border-surface-800 dark:bg-surface-950">
        <nav
          aria-label={commonT("providers")}
          className="flex shrink-0 gap-1 overflow-auto border-surface-200 border-b p-2 @md:w-48 @md:flex-col @md:border-r @md:border-b-0 @2xl:w-64 dark:border-surface-800"
        >
          <button
            aria-current={provider === "defaults" ? "page" : undefined}
            className={providerButtonClass(provider === "defaults")}
            onClick={() => setProvider("defaults")}
            type="button"
          >
            <SlidersHorizontal className="size-4 shrink-0" />
            {settingsT("defaults")}
          </button>
          {ALL_PROVIDERS.map((id) => {
            const { cardMark, Icon, label } = PROVIDER_PRESENTATION[id];
            const count = groups.find((group) => group.provider === id)?.models
              .length;
            const updateLabel = updates.includes(id)
              ? uiT("cliUpdateAvailable", { version: latestVersions[id] ?? "" })
              : null;
            return (
              <button
                aria-current={id === provider ? "page" : undefined}
                className={cn(
                  providerButtonClass(id === provider),
                  !isProviderEnabled(id, settings) && "opacity-60",
                )}
                key={id}
                onClick={() => setProvider(id)}
                type="button"
              >
                {"logoSrc" in cardMark ? (
                  <img
                    alt=""
                    className="size-4 shrink-0 dark:invert"
                    src={cardMark.logoSrc}
                  />
                ) : (
                  <Icon aria-hidden="true" className={cardMark.iconClassName} />
                )}
                {label}
                {upgrading[id] || updateLabel ? (
                  <span className="flex size-3 shrink-0 items-center justify-center">
                    {upgrading[id] ? (
                      <Spinner className="size-3" />
                    ) : (
                      <StatusDot
                        aria-label={updateLabel ?? undefined}
                        pulse={false}
                        title={updateLabel ?? undefined}
                      />
                    )}
                  </span>
                ) : null}
                {count ? (
                  <span
                    className="ml-auto text-muted-foreground text-xs tabular-nums"
                    title={settingsT("selectedModels")}
                  >
                    {count}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>
        {provider === "defaults" ? (
          <div className="@container min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-3">
            <ModelPreferences {...preferences} />
            <SettingsGroup label={commonT("terminal")}>
              <SettingsControlRow
                description={settingsT("terminalDescription")}
                label={settingsT("shellPath")}
              >
                <TerminalShellSelect />
              </SettingsControlRow>
            </SettingsGroup>
          </div>
        ) : (
          <ProviderSettingsCard
            key={provider}
            provider={provider}
            updateVersion={
              updates.includes(provider) ? latestVersions[provider] : null
            }
            onUpgrade={() => void handleUpgrade(provider)}
            selectedModels={
              groups.find((group) => group.provider === provider)?.models ?? []
            }
            setSettings={setSettings}
            modelGroup={providerModelGroups[provider]}
            onModelGroupChange={(group) =>
              setProviderModelGroups((previous) => ({
                ...previous,
                [provider]: group,
              }))
            }
          />
        )}
      </div>
    </div>
  );
}
