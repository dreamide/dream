import { useTranslations } from "next-intl";
import {
  getDefaultGitGenerationModelSelection,
  getDefaultModelSelection,
} from "@/lib/ide-defaults";
import { ModelSelectionControl } from "./model-selection-control";
import {
  SettingsControlRow,
  SettingsGroup,
  SettingsSectionHeader,
} from "./settings-shared";
import { useProviderModelGroups } from "./use-provider-model-groups";

export function ModelPreferences() {
  const { groups, settings, setSettings } = useProviderModelGroups();
  const settingsT = useTranslations("settings");
  const selectedDefaultModel = getDefaultModelSelection(settings).model;
  const selectedGitGenerationModel =
    getDefaultGitGenerationModelSelection(settings).model;

  return (
    <>
      <SettingsSectionHeader title={settingsT("models")} />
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
      </SettingsGroup>
    </>
  );
}
