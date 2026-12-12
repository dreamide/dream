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
import {
  confirmDrafts,
  type DraftRequest,
  listenForDrafts,
} from "./draft-confirmation";
import type { FileEditorSessions } from "./file-editor-session";

export function DraftGuard({
  sessions,
  projects,
}: {
  sessions: FileEditorSessions;
  projects: readonly { id: string; path: string }[];
}) {
  const [request, setRequest] = useState<DraftRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const t = useTranslations("panels");
  const common = useTranslations("common");
  useEffect(() => {
    const remove = listenForDrafts((req) => {
      setFailed(false);
      setRequest(req);
    });
    if (getClientPlatform().kind === "desktop") {
      const host = window as Window & {
        confirmEditorDrafts?: () => boolean | Promise<boolean>;
      };
      host.confirmEditorDrafts = () => confirmDrafts(sessions);
      return () => {
        delete host.confirmEditorDrafts;
        remove();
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
      remove();
    };
  }, [sessions]);
  if (!request) return null;
  const finish = (approved: boolean) => {
    setRequest(null);
    request.finish(approved);
  };
  const save = async () => {
    setBusy(true);
    for (const { session, path } of request.files) {
      if (session.getSnapshot().buffers[path]?.status === "dirty")
        await session.save(path);
    }
    setBusy(false);
    if (!sessions.dirty(request.projectId).length) finish(true);
    else {
      setFailed(true);
      setRequest({ ...request, files: sessions.dirty(request.projectId) });
    }
  };
  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) finish(false);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("unsavedChanges")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("saveChangesDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="max-h-60 overflow-auto break-all font-mono text-xs">
          {request.files.map(({ projectId, path }) => (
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
            onClick={() => finish(false)}
          >
            {common("cancel")}
          </Button>
          <Button
            disabled={busy}
            variant="destructive"
            onClick={() => finish(true)}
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
