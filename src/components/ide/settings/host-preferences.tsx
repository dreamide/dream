import { useTranslations } from "next-intl";
import {
  getDefaultGitGenerationModelSelection,
  getDefaultModelSelection,
} from "@/lib/ide-defaults";
import { PermissionSelector } from "../chat/permission-selector";
import { ModelSelectionControl } from "./model-selection-control";
import {
  SettingsControlRow,
  SettingsGroup,
  SettingsSectionHeader,
  SettingsSwitchRow,
} from "./settings-shared";
import { TerminalShellSelect } from "./terminal-shell-select";
import { useProviderModelGroups } from "./use-provider-model-groups";

export function HostPreferences() {
  const { groups, settings, setSettings } = useProviderModelGroups();
  const commonT = useTranslations("common");
  const settingsT = useTranslations("settings");
  const selectedDefaultModel = getDefaultModelSelection(settings).model;
  const selectedGitGenerationModel =
    getDefaultGitGenerationModelSelection(settings).model;

  return (
    <>
      <SettingsSectionHeader title={commonT("general")} />
      <SettingsGroup>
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
        <SettingsControlRow
          description={settingsT("terminalDescription")}
          label={settingsT("shellPath")}
        >
          <TerminalShellSelect />
        </SettingsControlRow>
      </SettingsGroup>
    </>
  );
}
