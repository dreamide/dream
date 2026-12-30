import { Ellipsis, FolderOpen, Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { getApiErrorMessage } from "@/lib/api-client";
import type { ProjectConfig } from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import { useOpenLocalPath } from "../connection/use-open-local-path";
import { ProjectImage } from "../project-image";
import { hostHasCapability } from "../store/host-capabilities";
import { deleteCollectionImage } from "./collection-actions";
import { ImageView } from "./image-view";

type ImageMenuTarget = { anchor: HTMLButtonElement; file: string };

const ImageTile = memo(function ImageTile({
  file,
  menuOpen,
  onOpenMenu,
  onSelect,
  projectPath,
}: {
  file: string;
  menuOpen: boolean;
  onOpenMenu: (target: ImageMenuTarget) => void;
  onSelect: (file: string) => void;
  projectPath: string;
}) {
  const common = useTranslations("common");
  return (
    <div className="group relative aspect-square">
      <button
        aria-label={file}
        className="size-full overflow-hidden rounded-lg border border-border bg-muted/40 outline-none transition-colors hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500"
        onClick={() => onSelect(file)}
        title={file}
        type="button"
      >
        <ProjectImage
          alt=""
          className="size-full"
          filePath={file}
          projectPath={projectPath}
        />
      </button>
      <Button
        aria-expanded={menuOpen}
        aria-haspopup="menu"
        aria-label={`${common("more")}: ${file}`}
        className="absolute end-1.5 top-1.5 bg-background text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground focus-visible:opacity-100 aria-expanded:opacity-100 pointer-coarse:opacity-100 dark:bg-background"
        onClick={(event) => onOpenMenu({ anchor: event.currentTarget, file })}
        size="icon-xs"
        title={common("more")}
        variant="outline"
      >
        <Ellipsis className="size-4" />
      </Button>
    </div>
  );
});

/** The images in a collection's folder, beside its chats; or one of them. */
export const Gallery = ({
  active,
  files,
  onSelect,
  onUse,
  project,
  selected,
}: {
  active: boolean;
  /** Newest first; null until they are known. */
  files: readonly string[] | null;
  onSelect: (file: string | null) => void;
  /** Mentions an image in the chat's message. */
  onUse: (file: string) => void;
  project: ProjectConfig;
  selected: string | null;
}) => {
  const t = useTranslations("imagine");
  const common = useTranslations("common");
  const openLocalPath = useOpenLocalPath();
  const projectPath = project.path;
  const [menu, setMenu] = useState<ImageMenuTarget | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const requestDelete = (file: string) => {
    if (!hostHasCapability("delete-collection-image")) {
      toast.error(t("deleteUnsupported"));
      return;
    }
    setDeleting(file);
  };

  const remove = async (file: string) => {
    setPending(true);
    try {
      await deleteCollectionImage(project, file);
      if (selected === file) onSelect(null);
    } catch (error) {
      toast.error(getApiErrorMessage(error, t("failed")));
    } finally {
      setPending(false);
      setDeleting(null);
    }
  };

  const deleteDialog = deleting && active ? (
    <ConfirmationDialog
      cancelLabel={common("cancel")}
      confirmLabel={common("delete")}
      description={t("confirmDeleteImage", { name: deleting })}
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

  if (files && selected) {
    return (
      <>
        <ImageView
          active={active && !deleting}
          file={selected}
          files={files}
          onClose={() => onSelect(null)}
          onDelete={requestDelete}
          onSelect={onSelect}
          onUse={onUse}
          projectPath={projectPath}
        />
        {deleteDialog}
      </>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 ps-4 pe-12">
        <h2 className="font-medium text-sm">
          {t("images")}
          {files?.length ? (
            <span className="ms-2 text-muted-foreground">{files.length}</span>
          ) : null}
        </h2>
        <Button
          aria-label={t("showFolder")}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => openLocalPath(projectPath, null)}
          size="icon-sm"
          title={t("showFolder")}
          variant="ghost"
        >
          <FolderOpen />
        </Button>
      </header>
      {files === null ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="size-5 text-muted-foreground" />
        </div>
      ) : files.length === 0 ? (
        <p className="flex flex-1 items-center justify-center px-6 text-center text-muted-foreground text-sm">
          {t("noImages")}
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-4">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
            {files.map((file) => (
              <ImageTile
                file={file}
                key={file}
                menuOpen={menu?.file === file}
                onOpenMenu={setMenu}
                onSelect={onSelect}
                projectPath={projectPath}
              />
            ))}
          </div>
        </div>
      )}
      {menu && active && files?.includes(menu.file) ? (
        <DropdownMenu
          open
          onOpenChange={(open) => {
            if (!open) setMenu(null);
          }}
        >
          <DropdownMenuContent
            align="end"
            anchor={menu.anchor}
            className="w-max"
            finalFocus={false}
          >
            <DropdownMenuItem
              onClick={() => {
                setMenu(null);
                onUse(menu.file);
              }}
            >
              <Pencil />
              {common("edit")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                setMenu(null);
                requestDelete(menu.file);
              }}
            >
              <Trash2 />
              {common("delete")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {deleteDialog}
    </div>
  );
};
