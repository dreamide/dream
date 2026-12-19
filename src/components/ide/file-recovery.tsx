import { useTranslations } from "next-intl";
import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import type { FileBuffer } from "./file-buffers";
import type { FileEditorSession } from "./file-editor-session";

function download(path: string, content: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob([content], { type: "text/plain;charset=utf-8" }),
  );
  link.download = path.split(/[\\/]/).pop() || "draft.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function FileRecovery({
  session,
  path,
  buffer,
}: {
  session: FileEditorSession;
  path: string;
  buffer: FileBuffer;
}) {
  const t = useTranslations("panels");
  const common = useTranslations("common");
  const snapshot = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const review = snapshot.conflicts[path];
  const reading = review?.status === "loading";
  const saving = buffer.status === "saving";
  const disk = review?.status === "ready" ? review.diskContent : null;
  const error = review?.status === "failed" ? String(review.error) : null;

  return (
    <div className="flex flex-wrap justify-end gap-1">
      <Button
        size="xs"
        variant="outline"
        onClick={() => download(path, buffer.draftContent)}
      >
        {t("downloadDraft")}
      </Button>
      {buffer.status === "conflict" && (
        <Button
          size="xs"
          variant="outline"
          disabled={reading || saving}
          onClick={() => void session.reviewConflict(path)}
        >
          {t("compareDisk")}
        </Button>
      )}
      {error && <span role="alert">{error}</span>}
      <Dialog
        open={disk !== null}
        onOpenChange={(open) => {
          if (!open && !saving) session.dismissConflictReview(path);
        }}
      >
        <DialogContent className="sm:max-w-[90vw]">
          <DialogTitle>{path}</DialogTitle>
          <DialogDescription>{t("reloadDraftWarning")}</DialogDescription>
          <div className="grid min-w-0 grid-cols-2 gap-3">
            {[
              [t("unsavedChanges"), buffer.draftContent],
              [t("onDisk"), disk],
            ].map(([title, text]) => (
              <div key={title} className="min-w-0">
                <strong>{title}</strong>
                <pre className="mt-2 h-[55vh] overflow-auto border p-2 text-xs">
                  {text}
                </pre>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button
              disabled={saving}
              variant="outline"
              onClick={() => session.dismissConflictReview(path)}
            >
              {common("cancel")}
            </Button>
            <Button
              disabled={saving}
              variant="outline"
              onClick={() => session.reload(path)}
            >
              {t("reloadFromDisk")}
            </Button>
            <Button
              disabled={saving || reading}
              variant="destructive"
              onClick={() => void session.overwriteConflict(path)}
            >
              {t("overwriteDisk")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
