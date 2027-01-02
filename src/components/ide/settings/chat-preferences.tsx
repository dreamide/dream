import { useTranslations } from "next-intl";
import {
  getDefaultGitGenerationModelSelection,
  getDefaultModelSelection,
} from "@/lib/ide-defaults";
import { PermissionSelector } from "../chat/permission-selector";
import {
  HostReadOnlyNotice,
  HostSettingsGroup,
  useHostReadOnly,
} from "./host-scope";
import { ModelSelectionControl } from "./model-selection-control";
import {
  SettingsControlRow,
  SettingsGroup,
  SettingsSwitchRow,
} from "./settings-shared";
import { useProviderModelGroups } from "./use-provider-model-groups";

/** What new chats start with, which the Host keeps, and how chats look here. */
export function ChatPreferences() {
  const readOnly = useHostReadOnly();
  const { groups, settings, setSettings } = useProviderModelGroups();
  const settingsT = useTranslations("settings");
  const selectedDefaultModel = getDefaultModelSelection(settings).model;
  const selectedGitGenerationModel =
    getDefaultGitGenerationModelSelection(settings).model;

  return (
    <div className="space-y-8">
      <HostSettingsGroup label={settingsT("defaults")}>
        <HostReadOnlyNotice className="px-4 py-3" />
        <SettingsControlRow
          controlClassName="@2xl:w-auto"
          description={settingsT("defaultModelForNewChatsDescription")}
          label={settingsT("defaultModelForNewChats")}
        >
          <ModelSelectionControl
            disabled={readOnly}
            groups={groups}
            id="default-model"
            modelClassName="@2xl:w-56 @2xl:flex-none"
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
            disabled={readOnly}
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
          controlClassName="@2xl:w-auto"
          description={settingsT("defaultModelForCommitsDescription")}
          label={settingsT("defaultModelForCommits")}
        >
          <ModelSelectionControl
            disabled={readOnly}
            groups={groups}
            id="default-git-generation-model"
            modelClassName="@2xl:w-56 @2xl:flex-none"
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
          disabled={readOnly}
          description={settingsT("changeCheckpointsDescription")}
          label={settingsT("changeCheckpoints")}
          onCheckedChange={(checked) =>
            setSettings((previous) => ({
              ...previous,
              changeCheckpoints: checked,
            }))
          }
        />
      </HostSettingsGroup>

      <SettingsGroup label={settingsT("chatMessages")}>
        <SettingsSwitchRow
          checked={settings.showReasoningSummaries}
          description={settingsT("showReasoningSummariesDescription")}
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
  );
}
