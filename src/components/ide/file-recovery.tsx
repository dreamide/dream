import { useTranslations } from "next-intl";
import { useState } from "react";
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
  const [disk, setDisk] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  async function compare() {
    setReading(true);
    setError(null);
    try {
      setDisk(await session.readDisk(path));
    } catch (e) {
      setError(String(e));
    } finally {
      setReading(false);
    }
  }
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
          disabled={reading}
          onClick={() => void compare()}
        >
          {t("compareDisk")}
        </Button>
      )}
      {error && <span role="alert">{error}</span>}
      <Dialog
        open={disk !== null}
        onOpenChange={(open) => {
          if (!open) setDisk(null);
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
            <Button variant="outline" onClick={() => setDisk(null)}>
              {common("cancel")}
            </Button>
            <Button variant="outline" onClick={() => session.reload(path)}>
              {t("reloadFromDisk")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                if (disk !== null) void session.save(path, disk);
              }}
            >
              {t("overwriteDisk")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
