import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";

export const CheckForUpdatesButton = () => {
  const updatesT = useTranslations("updates");
  const [checking, setChecking] = useState(false);

  const handleCheckForUpdates = async () => {
    const desktopApi = getDesktopApi();
    if (!desktopApi || checking) {
      return;
    }

    setChecking(true);
    try {
      const status = await desktopApi.checkForUpdates();
      switch (status.state) {
        case "not-available":
          toast.success(updatesT("upToDate"));
          break;
        case "downloaded":
          toast.success(
            status.updateVersion
              ? updatesT("updateReadyVersion", {
                  version: status.updateVersion,
                })
              : updatesT("updateReady"),
          );
          break;
        case "available":
        case "downloading":
          toast.info(updatesT("downloadingUpdate"));
          break;
        case "disabled":
          toast.info(updatesT("updatesDisabled"));
          break;
        case "error":
          toast.error(updatesT("updateError"), {
            description: status.error ?? undefined,
          });
          break;
      }
    } catch (error) {
      toast.error(updatesT("updateError"), {
        description: desktopErrorMessage(error),
      });
    } finally {
      setChecking(false);
    }
  };

  return (
    <Button
      aria-busy={checking}
      disabled={checking}
      onClick={handleCheckForUpdates}
      size="sm"
      variant="outline"
    >
      {checking ? <Spinner /> : <RefreshCw />}
      {updatesT(checking ? "checkingUpdate" : "checkForUpdates")}
    </Button>
  );
};
