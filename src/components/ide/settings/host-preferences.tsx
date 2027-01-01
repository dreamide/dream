import { useTranslations } from "next-intl";
import { PermissionSelector } from "../chat/permission-selector";
import { useIdeStore } from "../ide-store";
import {
  SettingsControlRow,
  SettingsGroup,
  SettingsSectionHeader,
  SettingsSwitchRow,
} from "./settings-shared";
import { TerminalShellSelect } from "./terminal-shell-select";

export function HostPreferences() {
  const commonT = useTranslations("common");
  const settingsT = useTranslations("settings");
  const settings = useIdeStore((s) => s.settings);
  const setSettings = useIdeStore((s) => s.setSettings);
  return (
    <>
      <SettingsSectionHeader title={commonT("general")} />
      <SettingsGroup>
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
