import { useTranslations } from "next-intl";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import { getApiErrorMessage } from "@/lib/api-client";
import type { ProjectConfig } from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import { hostHasCapability } from "../store/host-capabilities";
import { deleteCollectionImage } from "./collection-actions";

/** Deletes a collection's images, once the user has confirmed it. */
export const useDeleteImages = (
  project: ProjectConfig,
  onDeleted: (files: readonly string[]) => void,
) => {
  const t = useTranslations("imagine");
  const common = useTranslations("common");
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [pending, setPending] = useState(false);

  const requestDelete = useCallback(
    (files: string[]) => {
      if (!hostHasCapability("delete-collection-image")) {
        toast.error(t("deleteUnsupported"));
        return;
      }
      setDeleting(files);
    },
    [t],
  );

  const remove = async (files: string[]) => {
    setPending(true);
    try {
      for (const file of files) await deleteCollectionImage(project, file);
      onDeleted(files);
    } catch (error) {
      toast.error(getApiErrorMessage(error, t("failed")));
    } finally {
      setPending(false);
      setDeleting(null);
    }
  };

  const deleteDialog = deleting ? (
    <ConfirmationDialog
      cancelLabel={common("cancel")}
      confirmLabel={common("delete")}
      description={
        deleting.length > 1
          ? t("confirmDeleteVersions", {
              count: deleting.length,
              name: deleting[0],
            })
          : t("confirmDeleteImage", { name: deleting[0] })
      }
      disabled={pending}
      dismissOnBackdropClick
      onConfirm={() => void remove(deleting)}
      onOpenChange={(open) => {
        if (!open && !pending) setDeleting(null);
      }}
      open
      title={t("deleteImage")}
      variant="destructive"
    />
  ) : null;

  return { deleteDialog, requestDelete };
};
