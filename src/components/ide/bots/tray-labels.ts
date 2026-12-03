// The words of the desktop's tray (electron/desktop-tray.js), in the user's
// language: the tray appears when the window is closed while a Bot schedule
// on the home host will run, which the desktop asks the host itself.
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { getDesktopApi } from "@/lib/electron";

export const useTrayLabels = () => {
  const t = useTranslations("bots");
  useEffect(() => {
    getDesktopApi()?.setTrayLabels({
      open: t("trayOpen"),
      quit: t("trayQuit"),
      tooltip: t("trayTooltip"),
    });
  }, [t]);
};
