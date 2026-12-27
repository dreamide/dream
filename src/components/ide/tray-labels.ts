// Tray labels for an in-process Local Host with direct access enabled.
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
