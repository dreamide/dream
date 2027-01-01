import { RotateCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { getDesktopApi } from "@/lib/electron";
import { useIdeStore } from "../ide-store";

export function HostUpdateButton() {
  const t = useTranslations("settings");
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const desktop = getDesktopApi();
    if (!desktop || desktop.externalOrigin || desktop.hostMode !== "detached")
      return;
    let live = true;
    const refresh = async () => {
      const status = await desktop.getLocalHostStatus().catch(() => null);
      if (live) setStale(Boolean(status?.running && status.stale));
    };
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, []);
  if (!stale) return null;
  return (
    <Button
      variant="accent-subtle"
      size="sm"
      className="[-webkit-app-region:no-drag]"
      onClick={() => {
        const state = useIdeStore.getState();
        state.setSettingsSection("localControls");
        state.setSettingsOpen(true);
      }}
    >
      <RotateCw />
      {t("hostRestartNeeded")}
    </Button>
  );
}
