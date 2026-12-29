import { useTranslations } from "next-intl";
import { useCallback } from "react";
import { toast } from "sonner";
import { getDesktopApi } from "@/lib/electron";
import { useIdeStore } from "../ide-store";
export const useOpenLocalPath = () => {
  const t = useTranslations("hostConnection");
  const openExternalPath = useIdeStore((state) => state.openExternalPath);

  return useCallback(
    (path: string, _projectId: string | null) => {
      const host = getDesktopApi()?.externalOrigin;
      if (host) {
        toast(t("pathOnHost", { host, path }));
        return;
      }
      openExternalPath(path);
    },
    [openExternalPath, t],
  );
};
