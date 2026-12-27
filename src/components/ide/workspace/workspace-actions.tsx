import { Settings } from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { useIdeStore } from "../ide-store";
import { useShortcutTitle } from "../shortcuts/shortcut-keys";
import { WorkspaceNavButton } from "./nav-button";
import { UsageButton } from "./usage-button";

export const WorkspaceActions = ({ className }: { className?: string }) => {
  const t = useTranslations("common");
  const setSettingsOpen = useIdeStore((s) => s.setSettingsOpen);
  const setSettingsSection = useIdeStore((s) => s.setSettingsSection);
  const settingsTitle = useShortcutTitle("openSettings", t("settings"));

  const openSettings = () => {
    setSettingsSection("appearance");
    setSettingsOpen(true);
  };

  return (
    <div className={cn("flex shrink-0 flex-col gap-1", className)}>
      <UsageButton />
      <WorkspaceNavButton
        aria-haspopup="dialog"
        aria-label={t("settings")}
        onClick={openSettings}
        title={settingsTitle}
      >
        <Settings className="size-4" />
      </WorkspaceNavButton>
    </div>
  );
};
