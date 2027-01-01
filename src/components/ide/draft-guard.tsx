import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { getClientPlatform } from "@/lib/connections/platform";
import { getDesktopApi } from "@/lib/electron";
import type {
  DraftCloseRequest,
  FileEditorSessions,
} from "./file-editor-session";

export function DraftGuard({
  sessions,
  flushWorkspace,
  projects,
}: {
  sessions: FileEditorSessions;
  flushWorkspace: () => Promise<boolean>;
  projects: readonly { id: string; path: string }[];
}) {
  const [request, setRequest] = useState<DraftCloseRequest | null>(null);
  const [files, setFiles] = useState<DraftCloseRequest["files"]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const t = useTranslations("panels");
  const common = useTranslations("common");

  useEffect(() => {
    const stopConfirmer = sessions.setCloseConfirmer((next) => {
      setFailed(false);
      setRequest(next);
      setFiles(next ? [...next.files] : []);
    });
    const stopChanges = sessions.subscribe(() => {
      setRequest((current) => {
        if (!current) return null;
        setFiles([...current.files]);
        return current;
      });
    });

    const desktop =
      getClientPlatform().kind === "desktop" ? getDesktopApi() : null;
    if (desktop?.onConfirmEditorDrafts) {
      const stopDesktop = desktop.onConfirmEditorDrafts(({ requestId }) => {
        const reply = (
          outcome: Parameters<typeof desktop.answerConfirmEditorDrafts>[1],
        ) => desktop.answerConfirmEditorDrafts(requestId, outcome);
        const confirm = async () => {
          reply("pending");
          if (!(await sessions.confirmClose())) return reply(false);
          // Main keeps the workspace writer open until this acknowledgment.
          reply("saving");
          const drafts = sessions
            .dirty()
            .map(({ session, path }) => session.getSnapshot().buffers[path]);
          if (!(await flushWorkspace())) return reply("save-failed");
          // A new edit during the flush has never been approved for discard.
          reply(
            sessions
              .dirty()
              .every(({ session, path }) =>
                drafts.includes(session.getSnapshot().buffers[path]),
              ),
          );
        };
        void confirm().catch((error) => {
          console.error("Unable to prepare the workspace for close", error);
          reply("save-failed");
        });
      });
      return () => {
        stopDesktop();
        stopChanges();
        stopConfirmer();
      };
    }

    const warn = (event: BeforeUnloadEvent) => {
      if (!sessions.dirty().length) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("beforeunload", warn);
      stopChanges();
      stopConfirmer();
    };
  }, [sessions, flushWorkspace]);

  if (!request) return null;

  const save = async () => {
    setBusy(true);
    const result = await request.saveAll();
    setBusy(false);
    if (!result.savedAll) {
      setFailed(true);
      setFiles(result.remaining);
    }
  };

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) request.cancel();
      }}
    >
      <AlertDialogContent className="z-[80]" overlayClassName="z-[80]">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("unsavedChanges")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("saveChangesDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="max-h-60 overflow-auto break-all font-mono text-xs">
          {files.map(({ projectId, path }) => (
            <li key={JSON.stringify([projectId, path])}>
              {projects.find((p) => p.id === projectId)?.path ?? projectId}/
              {path}
            </li>
          ))}
        </ul>
        {failed && (
          <p role="alert" className="text-destructive text-sm">
            {t("failedToSaveFile")}
          </p>
        )}
        <AlertDialogFooter>
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => request.cancel()}
          >
            {common("cancel")}
          </Button>
          <Button
            disabled={busy}
            variant="destructive"
            onClick={() => request.discard()}
          >
            {t("dontSave")}
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            {common("save")}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
