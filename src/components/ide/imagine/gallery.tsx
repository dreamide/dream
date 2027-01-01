import { Layers, MessageSquarePlus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { CopyProjectImageButton } from "../copy-project-image-button";
import { ProjectImage } from "../project-image";
import type { ImageStack } from "./image-stacks";

const TILE_ACTION_CLASS_NAME =
  "bg-background text-muted-foreground hover:text-foreground dark:bg-background";

const ImageTile = memo(function ImageTile({
  onDelete,
  onSelect,
  onUse,
  projectPath,
  stack,
}: {
  onDelete: (files: string[]) => void;
  onSelect: (file: string) => void;
  onUse: (file: string) => void;
  projectPath: string;
  stack: ImageStack;
}) {
  const t = useTranslations("imagine");
  const common = useTranslations("common");
  const { latest: file, versions } = stack;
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
      {versions.length > 1 ? (
        <span
          className="pointer-events-none absolute start-1.5 bottom-1.5 flex items-center gap-1 rounded-md border border-border bg-background px-1.5 py-0.5 text-xs"
          title={t("versions")}
        >
          <Layers className="size-3" />
          {versions.length}
        </span>
      ) : null}
      <div className="absolute end-1.5 top-1.5 flex gap-1 opacity-0 focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
        <Button
          aria-label={`${t("useInChat")}: ${file}`}
          className={TILE_ACTION_CLASS_NAME}
          onClick={() => onUse(file)}
          size="icon-xs"
          title={t("useInChat")}
          variant="outline"
        >
          <MessageSquarePlus />
        </Button>
        <CopyProjectImageButton
          className={TILE_ACTION_CLASS_NAME}
          file={file}
          projectPath={projectPath}
          size="icon-xs"
          variant="outline"
        />
        <Button
          aria-label={`${common("delete")}: ${file}`}
          className={TILE_ACTION_CLASS_NAME}
          onClick={() => onDelete(versions.map((version) => version.file))}
          size="icon-xs"
          title={common("delete")}
          variant="outline"
        >
          <Trash2 />
        </Button>
      </div>
    </div>
  );
});

/** The images in a collection's folder, beside its chats. */
export const Gallery = ({
  onDelete,
  onSelect,
  onUse,
  projectPath,
  stacks,
}: {
  onDelete: (files: string[]) => void;
  onSelect: (file: string) => void;
  /** Mentions an image in the chat's message. */
  onUse: (file: string) => void;
  projectPath: string;
  /** Newest first; null until they are known. */
  stacks: readonly ImageStack[] | null;
}) => {
  const t = useTranslations("imagine");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center ps-4 pe-12">
        <h2 className="font-medium text-sm">
          {t("images")}
          {stacks?.length ? (
            <span className="ms-2 text-muted-foreground">{stacks.length}</span>
          ) : null}
        </h2>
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
            {stacks.map((stack) => (
              <ImageTile
                key={stack.versions[0].file}
                onDelete={onDelete}
                onSelect={onSelect}
                onUse={onUse}
                projectPath={projectPath}
                stack={stack}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
