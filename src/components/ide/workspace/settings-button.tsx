import { Settings } from "lucide-react";
import { useTranslations } from "next-intl";
import { useIdeStore } from "../ide-store";
import { useShortcutTitle } from "../shortcuts/shortcut-keys";
import { WorkspaceNavButton } from "./nav-button";

export const SettingsButton = ({ className }: { className?: string }) => {
  const t = useTranslations("common");
  const setSettingsOpen = useIdeStore((s) => s.setSettingsOpen);
  const setSettingsSection = useIdeStore((s) => s.setSettingsSection);
  const settingsTitle = useShortcutTitle("openSettings", t("settings"));

  const openSettings = () => {
    setSettingsSection("appearance");
    setSettingsOpen(true);
  };

  return (
    <WorkspaceNavButton
      aria-haspopup="dialog"
      aria-label={t("settings")}
      className={className}
      onClick={openSettings}
      title={settingsTitle}
    >
      <Settings className="size-4" />
    </WorkspaceNavButton>
  );
};
