import { Monitor, Moon, Sun } from "lucide-react";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { WindowControls } from "../header/window-controls";
import { ConnectionSettings } from "./connection-settings";

export function HostSetup() {
  const { theme, setTheme } = useTheme();
  const t = useTranslations("theme");
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <header className="flex h-12 shrink-0 items-center justify-end [-webkit-app-region:drag]">
        {!navigator.platform.startsWith("Mac") && <WindowControls />}
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="@container mx-auto max-w-3xl space-y-7 px-8 pt-4 pb-12">
          <div className="flex items-center justify-between">
            <h1 className="font-semibold text-2xl tracking-tight">Dream</h1>
            <ToggleGroup
              aria-label={t("theme")}
              size="sm"
              value={[theme ?? "system"]}
              onValueChange={([value]) => {
                if (value) setTheme(value);
              }}
            >
              <ToggleGroupItem value="system">
                <Monitor />
                {t("system")}
              </ToggleGroupItem>
              <ToggleGroupItem value="light">
                <Sun />
                {t("light")}
              </ToggleGroupItem>
              <ToggleGroupItem value="dark">
                <Moon />
                {t("dark")}
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
          <ConnectionSettings />
        </div>
      </main>
    </div>
  );
}
