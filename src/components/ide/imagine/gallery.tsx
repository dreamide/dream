import { AtSign, FolderOpen } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useOpenLocalPath } from "../connection/use-open-local-path";
import { ProjectImage } from "../project-image";
import { ImageView } from "./image-view";

const ImageTile = ({
  file,
  onSelect,
  onUse,
  projectPath,
}: {
  file: string;
  onSelect: (file: string) => void;
  onUse: (file: string) => void;
  projectPath: string;
}) => {
  const t = useTranslations("imagine");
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
        aria-label={`${t("useInChat")}: ${file}`}
        className="absolute end-1.5 top-1.5 bg-background opacity-0 focus-visible:opacity-100 group-hover:opacity-100 dark:bg-background"
        onClick={() => onUse(file)}
        size="icon-xs"
        title={t("useInChat")}
        variant="outline"
      >
        <AtSign />
      </Button>
    </div>
  );
};

/** The images in a collection's folder, beside its chats; or one of them. */
export const Gallery = ({
  active,
  files,
  onSelect,
  onUse,
  projectPath,
  selected,
}: {
  active: boolean;
  /** Newest first; null until they are known. */
  files: readonly string[] | null;
  onSelect: (file: string | null) => void;
  /** Mentions an image in the chat's message. */
  onUse: (file: string) => void;
  projectPath: string;
  selected: string | null;
}) => {
  const t = useTranslations("imagine");
  const openLocalPath = useOpenLocalPath();

  if (files && selected) {
    return (
      <ImageView
        active={active}
        file={selected}
        files={files}
        onClose={() => onSelect(null)}
        onSelect={onSelect}
        onUse={onUse}
        projectPath={projectPath}
      />
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 px-4">
        <h2 className="font-medium text-sm">
          {t("images")}
          {files?.length ? (
            <span className="ms-2 text-muted-foreground">{files.length}</span>
          ) : null}
        </h2>
        <Button
          aria-label={t("showFolder")}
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
                onSelect={onSelect}
                onUse={onUse}
                projectPath={projectPath}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
