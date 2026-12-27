import { FolderOpen } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { getClientPlatform } from "@/lib/connections/platform";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { hostReach, useIdeStore } from "../ide-store";
import { isHostConnected } from "../store/host-reach";
import { HOME_FOLDER_INPUT } from "./folder-path";
import { FolderPathField } from "./folder-path-field";
import { createOpenProjectAttempt } from "./open-project-attempt";
import { useOpenProjectDialog } from "./open-project-dialog-state";

export const OpenProjectDialog = () => {
  const open = useOpenProjectDialog((state) => state.open);
  const setOpen = useOpenProjectDialog((state) => state.setOpen);
  // Mounted only while open, so each opening starts fresh.
  return open ? <OpenProjectForm onClose={() => setOpen(false)} /> : null;
};

const OpenProjectForm = ({ onClose }: { onClose: () => void }) => {
  const t = useTranslations("openProject");
  const sshT = useTranslations("sshHosts");
  const platform = getClientPlatform();
  const desktop = platform.desktop;
  const openProject = useIdeStore((state) => state.openProject);
  const setSettingsOpen = useIdeStore((state) => state.setSettingsOpen);
  const homeState = useConnectionState(LOCAL_HOST_ID);

  const hostId = LOCAL_HOST_ID;
  const [path, setPath] = useState(HOME_FOLDER_INPUT);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dependencies = useRef({ desktop, openProject });
  dependencies.current = { desktop, openProject };
  const [attempt] = useState(() =>
    createOpenProjectAttempt({
      connect: (id) => hostReach.reach(id),
      resolveFolder: async (id, folder, signal) =>
        (
          await apiClient.hostDirectories(
            { path: folder },
            { hostId: id, signal },
          )
        ).path,
      pickFolder: () =>
        dependencies.current.desktop?.pickProjectDirectory() ??
        Promise.resolve(null),
      openProject: (id, folder, signal) =>
        dependencies.current.openProject(folder, { hostId: id, signal }),
    }),
  );
  useEffect(() => () => attempt.cancel(), [attempt]);

  const cancelAttempt = () => {
    attempt.cancel();
    setOpening(false);
  };
  const close = () => {
    cancelAttempt();
    onClose();
  };

  const handleAttempt = async (work: ReturnType<typeof attempt.typed>) => {
    setOpening(true);
    setError(null);
    const result = await work;
    if (result.status === "cancelled") return;
    setOpening(false);
    if (result.status === "failed") {
      setError(getApiErrorMessage(result.error, sshT("foldersFailed")));
    } else if (result.status === "opened") {
      setSettingsOpen(false);
      onClose();
    }
  };

  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) close();
      }}
      open
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (path.trim()) void handleAttempt(attempt.typed(hostId, path));
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="open-project-path">{sshT("folderPath")}</Label>
            <FolderPathField
              hostId={hostId}
              id="open-project-path"
              key={hostId}
              onChange={(next) => {
                if (next !== path) cancelAttempt();
                setPath(next);
                setError(null);
              }}
              trailing={
                desktop && !desktop.externalOrigin ? (
                  <Button
                    onClick={() => void handleAttempt(attempt.browse(hostId))}
                    type="button"
                    variant="outline"
                  >
                    <FolderOpen className="size-4" />
                    {t("browse")}
                  </Button>
                ) : null
              }
              unavailable={
                isHostConnected(
                  { hosts: {} },
                  hostId,
                  homeState,
                ) ? undefined : (
                  <Spinner className="size-4" />
                )
              }
              value={path}
            />
            {error ? (
              <p className="break-words text-destructive text-xs">{error}</p>
            ) : null}
          </div>
          <DialogFooter className="sm:justify-between">
            <div className="flex gap-2">
              <Button onClick={close} type="button" variant="ghost">
                {sshT("cancel")}
              </Button>
              <Button disabled={opening || !path.trim()} type="submit">
                {opening ? <Spinner className="size-3.5" /> : null}
                {sshT("open")}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
