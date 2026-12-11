// The words of the desktop's tray (electron/desktop-tray.js), in the user's
// language: the tray appears when the window is closed while remote access is
// enabled on the home host.
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { getDesktopApi } from "@/lib/electron";

export const useTrayLabels = () => {
  const t = useTranslations("workspace");
  useEffect(() => {
    getDesktopApi()?.setTrayLabels({
      open: t("trayOpen"),
      quit: t("trayQuit"),
      tooltip: t("trayTooltip"),
    });
  }, [t]);
};
