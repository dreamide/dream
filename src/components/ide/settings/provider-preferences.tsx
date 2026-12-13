import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import { useTranslations } from "next-intl";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import {
  getDefaultGitGenerationModelSelection,
  getDefaultModelSelection,
  getProviderForModel,
} from "@/lib/ide-defaults";
import type { AiProvider, AppSettings } from "@/types/ide";
import { PERMISSION_MODE_OPTIONS } from "../chat/permission-selector";
import { useIdeStore } from "../ide-store";
import { ALL_PROVIDERS } from "../ide-types";
import { isOrdinaryProject } from "../project-kind";
import {
  ModelSelectionControl,
  SettingsControlRow,
  SettingsGroup,
  SettingsSwitchRow,
} from "../settings";
import { hostHasCapability } from "../store/host-capabilities";
import {
  hostModelGroups,
  providersForHost,
  settingsForHost,
} from "../store/host-preferences";
import { HOST_SETTINGS_CAPABILITY } from "../store/host-settings-sync";
import { ProviderSettingsCard } from "./provider-settings-card";

export function ProviderPreferences({
  hostId,
  homeLabel,
}: {
  hostId: string;
  homeLabel: string;
}) {
  const commonT = useTranslations("common");
  const chatT = useTranslations("chat");
  const settingsT = useTranslations("settings");
  const local = hostId === LOCAL_HOST_ID;
  const settings = useIdeStore((s) => settingsForHost(s, hostId));
  const providerModels = useIdeStore(
    (s) => providersForHost(s, hostId).providerModels,
  );
  const remote = useIdeStore((s) => s.remoteSettings[hostId]);
  const refresh = useIdeStore((s) => s.refreshProviderModels);
  const refreshSettings = useIdeStore((s) => s.refreshRemoteSettings);
  const update = useIdeStore((s) => s.changeRemoteSettings);
  const setLocal = useIdeStore((s) => s.setSettings);
  const projects = useIdeStore((s) => s.projects);
  const folders = projects.filter(
    (p) => getProjectHostId(p) === hostId && isOrdinaryProject(p),
  );
  const updateProject = useIdeStore((s) => s.updateProject);
  const [projectId, setProjectId] = useState("");
  const project = folders.find((p) => p.id === projectId);
  const permission =
    project?.defaultPermissionMode ?? settings.defaultPermissionMode;
  const [confirmReset, setConfirmReset] = useState(false);
  const setSettings = (change: (previous: AppSettings) => AppSettings) => {
    if (local) setLocal(change);
    else void update(hostId, change);
  };
  useEffect(() => {
    void refresh({ hostId });
  }, [hostId, refresh]);
  // The model tab chosen on each card that groups its models.
  const [providerModelGroups, setProviderModelGroups] = useState<
    Partial<Record<AiProvider, string>>
  >({});

  const groupedDefaultModelOptions = useMemo(
    () => hostModelGroups(settings, providerModels, !local),
    [local, providerModels, settings],
  );
  const selectedDefaultModel = getDefaultModelSelection(settings).model;
  const selectedGitGenerationModel =
    getDefaultGitGenerationModelSelection(settings).model;
  const selectedPermissionOption =
    PERMISSION_MODE_OPTIONS.find((option) => option.value === permission) ??
    PERMISSION_MODE_OPTIONS[0];

  const installedProviderCount = ALL_PROVIDERS.filter(
    (provider) => providerModels[provider].installed,
  ).length;

  if (!local && !hostHasCapability(hostId, HOST_SETTINGS_CAPABILITY))
    return (
      <p className="text-muted-foreground text-sm">
        {settingsT("hostSettingsUnsupported")}
      </p>
    );
  if (!local && !remote) return <p>{commonT("loading")}</p>;
  if (remote?.error)
    return (
      <div role="alert" className="flex items-center gap-3 text-sm">
        {remote.error}
        <Button variant="outline" onClick={() => void refreshSettings(hostId)}>
          {commonT("refresh")}
        </Button>
      </div>
    );

  const hasOverrides = remote && Object.keys(remote.overrides).length > 0;
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-sm">
        <span>
          {local
            ? settingsT("homeDefaults")
            : settingsT(hasOverrides ? "hostOverrides" : "hostInherits", {
                home: homeLabel,
              })}
        </span>
        {hasOverrides && remote.canInherit && (
          <Button
            size="sm"
            variant="outline"
            disabled={remote.saving}
            onClick={() => setConfirmReset(true)}
          >
            {settingsT("inheritDefaults")}
          </Button>
        )}
      </div>
      <AlertDialog open={confirmReset} onOpenChange={setConfirmReset}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{settingsT("inheritDefaults")}</AlertDialogTitle>
            <AlertDialogDescription>
              {settingsT("inheritConfirm", { home: homeLabel })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{commonT("cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => void update(hostId, "inherit")}>
              {settingsT("inheritDefaults")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <div
        inert={remote?.saving}
        aria-busy={remote?.saving}
        className="space-y-7"
      >
        <SettingsGroup label={settingsT("models")}>
          {folders.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
              <span className="font-medium text-sm">
                {settingsT("newChatsIn")}
              </span>
              <Select
                value={project?.id ?? "host"}
                onValueChange={(value) =>
                  setProjectId(value === "host" ? "" : (value ?? ""))
                }
              >
                <SelectTrigger
                  aria-label={settingsT("newChatsIn")}
                  className="max-w-xs"
                >
                  <SelectValue>
                    {project?.name ?? settingsT("hostDefaults")}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="host">
                    {settingsT("hostDefaults")}
                  </SelectItem>
                  {folders.map((folder) => (
                    <SelectItem key={folder.id} value={folder.id}>
                      <span className="flex min-w-0 flex-col">
                        <span>{folder.name}</span>
                        <span className="max-w-72 truncate text-muted-foreground text-xs">
                          {folder.path}
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {project &&
                (project.useProjectModel || project.defaultPermissionMode) && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      updateProject(project.id, (current) => ({
                        ...current,
                        useProjectModel: undefined,
                        defaultPermissionMode: undefined,
                        model: selectedDefaultModel,
                        provider:
                          getProviderForModel(selectedDefaultModel, settings) ??
                          current.provider,
                        modelSpeed: settings.defaultModelSpeed,
                        reasoningEffort: settings.defaultReasoningEffort,
                      }))
                    }
                  >
                    {settingsT("useHostDefaults")}
                  </Button>
                )}
            </div>
          )}
          <SettingsControlRow
            controlClassName="md:w-[34rem]"
            description={settingsT("defaultModelForNewChatsDescription")}
            label={settingsT("defaultModelForNewChats")}
          >
            <ModelSelectionControl
              groups={groupedDefaultModelOptions}
              id="default-model"
              onChange={(next) =>
                project
                  ? updateProject(project.id, (current) => ({
                      ...current,
                      ...next,
                      useProjectModel: true,
                      provider:
                        getProviderForModel(next.model, settings) ??
                        current.provider,
                    }))
                  : setSettings((previous) => ({
                      ...previous,
                      defaultModel: next.model,
                      defaultModelSpeed: next.modelSpeed,
                      defaultReasoningEffort: next.reasoningEffort,
                    }))
              }
              value={
                project?.useProjectModel
                  ? project
                  : {
                      model: selectedDefaultModel,
                      modelSpeed: settings.defaultModelSpeed,
                      reasoningEffort: settings.defaultReasoningEffort,
                    }
              }
            />
          </SettingsControlRow>

          <SettingsControlRow
            controlClassName="w-auto md:w-auto"
            description={settingsT("defaultPermissionModeDescription")}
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
                if (project) {
                  updateProject(project.id, (current) => ({
                    ...current,
                    defaultPermissionMode: option.value,
                  }));
                  return;
                }
                setSettings((previous) => ({
                  ...previous,
                  defaultPermissionMode: option.value,
                }));
              }}
              value={permission}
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
        </SettingsGroup>
        <SettingsGroup label={settingsT("mcpHost")}>
          <SettingsControlRow
            controlClassName="md:w-[34rem]"
            description={settingsT("defaultModelForCommitsDescription")}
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

        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <h3 className="font-medium text-base">{commonT("providers")}</h3>
              <p className="text-muted-foreground text-sm">
                {settingsT("hostLogin")}
              </p>
              {providerModels.fetchedAt ? (
                <p className="text-muted-foreground text-xs">
                  {settingsT("lastChecked", {
                    date: new Date(providerModels.fetchedAt).toLocaleString(),
                  })}
                </p>
              ) : null}
            </div>
          </div>

          {installedProviderCount === 0 &&
          !ALL_PROVIDERS.some((id) => providerModels[id].loading) ? (
            <p className="rounded-md px-3 py-2 text-muted-foreground text-sm">
              {settingsT("installProviders")}
            </p>
          ) : null}

          <div className="grid gap-3">
            {ALL_PROVIDERS.map((provider) => (
              <ProviderSettingsCard
                hostId={hostId}
                setSettings={setSettings}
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
      </div>
    </div>
  );
}
