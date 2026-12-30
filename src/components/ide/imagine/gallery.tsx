import {
  Ellipsis,
  FolderOpen,
  Layers,
  MessageSquarePlus,
  Pencil,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useCallback, useState } from "react";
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
import type { ImageStack } from "./image-stacks";
import { ImageView } from "./image-view";

type ImageMenuTarget = { anchor: HTMLButtonElement; file: string };

/** No stack holds an image that is still to be listed. */
const stackWith = (stacks: readonly ImageStack[] | null, file: string | null) =>
  stacks?.find(({ versions }) =>
    versions.some((version) => version.file === file),
  );

const ImageTile = memo(function ImageTile({
  file,
  menuOpen,
  onOpenMenu,
  onSelect,
  projectPath,
  versionCount,
}: {
  file: string;
  menuOpen: boolean;
  onOpenMenu: (target: ImageMenuTarget) => void;
  onSelect: (file: string) => void;
  projectPath: string;
  versionCount: number;
}) {
  const t = useTranslations("imagine");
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
      {versionCount > 1 ? (
        <span
          className="pointer-events-none absolute start-1.5 bottom-1.5 flex items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-xs"
          title={t("versions")}
        >
          <Layers className="size-3" />
          {versionCount}
        </span>
      ) : null}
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
  chatId,
  stacks,
  onSelect,
  onUse,
  project,
  selected,
}: {
  active: boolean;
  /** The chat that makes the edits; null while there is none. */
  chatId: string | null;
  /** Newest first; null until they are known. */
  stacks: readonly ImageStack[] | null;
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
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [editFocus, setEditFocus] = useState(0);
  const [pending, setPending] = useState(false);

  const shown = selected ? stackWith(stacks, selected) : undefined;
  const close = useCallback(() => {
    setEditFocus(0);
    onSelect(null);
  }, [onSelect]);
  const step = useCallback(
    (by: 1 | -1) => {
      const next =
        stacks && shown ? stacks[stacks.indexOf(shown) + by] : undefined;
      if (next) onSelect(next.latest);
    },
    [onSelect, shown, stacks],
  );

  const requestDelete = (files: string[]) => {
    if (!hostHasCapability("delete-collection-image")) {
      toast.error(t("deleteUnsupported"));
      return;
    }
    setDeleting(files);
  };

  const remove = async (files: string[]) => {
    setPending(true);
    try {
      for (const file of files) await deleteCollectionImage(project, file);
      if (selected && files.includes(selected)) {
        const left = shown?.versions.filter(
          ({ file }) => !files.includes(file),
        );
        onSelect(left?.at(-1)?.file ?? null);
      }
    } catch (error) {
      toast.error(getApiErrorMessage(error, t("failed")));
    } finally {
      setPending(false);
      setDeleting(null);
    }
  };

  const deleteDialog =
    deleting && active ? (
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

  if (selected && shown) {
    return (
      <>
        <ImageView
          active={active && !deleting}
          file={selected}
          chatId={chatId}
          editFocus={editFocus}
          onClose={close}
          onDelete={(file) => requestDelete([file])}
          onSelect={onSelect}
          onStep={step}
          projectId={project.id}
          stack={shown}
          projectPath={projectPath}
        />
        {deleteDialog}
      </>
    );
  }
  const menuStack = menu ? stackWith(stacks, menu.file) : undefined;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 ps-4 pe-12">
        <h2 className="font-medium text-sm">
          {t("images")}
          {stacks?.length ? (
            <span className="ms-2 text-muted-foreground">{stacks.length}</span>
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
      {stacks === null ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner className="size-5 text-muted-foreground" />
        </div>
      ) : stacks.length === 0 ? (
        <p className="flex flex-1 items-center justify-center px-6 text-center text-muted-foreground text-sm">
          {t("noImages")}
        </p>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-4">
          <div className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3">
            {stacks.map(({ latest: file, versions }) => (
              <ImageTile
                file={file}
                key={versions[0].file}
                menuOpen={menu?.file === file}
                onOpenMenu={setMenu}
                onSelect={(next) => {
                  setEditFocus(0);
                  onSelect(next);
                }}
                projectPath={projectPath}
                versionCount={versions.length}
              />
            ))}
          </div>
        </div>
      )}
      {menu && active && menuStack ? (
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
                setEditFocus((count) => count + 1);
                onSelect(menu.file);
              }}
            >
              <Pencil />
              {common("edit")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                setMenu(null);
                onUse(menu.file);
              }}
            >
              <MessageSquarePlus />
              {t("useInChat")}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                setMenu(null);
                requestDelete(menuStack.versions.map(({ file }) => file));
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
