import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { getApiErrorMessage } from "@/lib/api-client";
import type { ProjectConfig } from "@/types/ide";
import { HostAwayNotice, useHostAway } from "../connection/host-away-notice";
import { useIdeStore } from "../ide-store";
import {
  collectionEditor,
  collectionsReady,
  deleteCollection,
  hostKeepsCollections,
} from "./collection-actions";

export const CollectionDialog = ({
  onClose,
  project,
  remove,
}: {
  onClose: () => void;
  /** The collection to rename or delete; none to create one. */
  project?: ProjectConfig;
  remove: boolean;
}) => {
  const t = useTranslations("imagine");
  const common = useTranslations("common");
  const app = useTranslations("app");
  const [save] = useState(() => collectionEditor(project));
  const [name, setName] = useState(project?.name ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const away = useHostAway(project ?? {});
  const blocked = useIdeStore((s) => s.persistenceBlocked);
  const ready = !away && !blocked && collectionsReady();
  const canSubmit = ready && !pending && (remove || !!name.trim());
  const title = remove
    ? t("deleteCollection")
    : project
      ? t("renameCollection")
      : t("newCollection");

  const submit = async () => {
    setPending(true);
    setError("");
    try {
      if (remove && project) {
        const reason = await deleteCollection(project.id);
        if (reason) {
          setError(t(reason));
          return;
        }
      } else await save(name.trim());
      onClose();
    } catch (reason) {
      setError(getApiErrorMessage(reason, t("failed")));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!pending && !open) onClose();
      }}
    >
      <DialogContent>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSubmit) void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {remove && project ? (
              <DialogDescription>
                {t("confirmDelete", { name: project.name })}
              </DialogDescription>
            ) : null}
          </DialogHeader>
          {remove ? (
            <p className="break-all text-muted-foreground text-sm">
              {project?.path}
            </p>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="collection-name">{common("name")}</Label>
              <Input
                autoFocus
                disabled={pending}
                id="collection-name"
                maxLength={200}
                onChange={(event) => setName(event.target.value)}
                required
                value={name}
              />
            </div>
          )}
          {away ? (
            <HostAwayNotice away={away} />
          ) : (
            (!ready || error) && (
              <p className="text-destructive text-sm" role="alert">
                {error ||
                  (blocked
                    ? app("workspaceLoadFailed")
                    : hostKeepsCollections()
                      ? t("failed")
                      : t("hostOutdated"))}
              </p>
            )
          )}
          <DialogFooter>
            <Button
              disabled={pending}
              onClick={onClose}
              type="button"
              variant="outline"
            >
              {common("cancel")}
            </Button>
            <Button
              disabled={!canSubmit}
              type="submit"
              variant={remove ? "destructive" : "default"}
            >
              {remove
                ? common("delete")
                : project
                  ? common("save")
                  : t("create")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
