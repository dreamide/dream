import { Image, Layers } from "lucide-react";
import { useTranslations } from "next-intl";
import { memo } from "react";
import { Spinner } from "@/components/ui/spinner";
import { ProjectImage } from "../project-image";
import { RightPanelHeader } from "../right-panel-header";
import type { ImageStack } from "./image-stacks";

const ImageTile = memo(function ImageTile({
  onSelect,
  projectPath,
  stack,
}: {
  onSelect: (file: string) => void;
  projectPath: string;
  stack: ImageStack;
}) {
  const t = useTranslations("imagine");
  const { latest: file, versions } = stack;
  return (
    <div className="relative aspect-square">
      <button
        aria-label={file}
        className="size-full overflow-hidden rounded-lg border border-border bg-muted/40 outline-none transition-colors hover:border-foreground/30 focus-visible:border-foreground/30"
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
    </div>
  );
});

/** The images in a collection's folder, beside its chats. */
export const Gallery = ({
  expanded,
  onClose,
  onSelect,
  onToggleExpanded,
  projectPath,
  stacks,
}: {
  expanded: boolean;
  onClose: () => void;
  onSelect: (file: string) => void;
  onToggleExpanded: () => void;
  projectPath: string;
  /** Newest first; null until they are known. */
  stacks: readonly ImageStack[] | null;
}) => {
  const t = useTranslations("imagine");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <RightPanelHeader
        count={stacks?.length || undefined}
        expanded={expanded}
        icon={Image}
        onClose={onClose}
        onToggleExpanded={onToggleExpanded}
        title={t("images")}
      />
      <div
        className="flex min-h-0 flex-1 flex-col overflow-y-auto"
        data-right-panel-body
      >
        {stacks === null ? (
          <div className="flex flex-1 items-center justify-center">
            <Spinner className="size-5 text-muted-foreground" />
          </div>
        ) : stacks.length === 0 ? (
          <p className="flex flex-1 items-center justify-center px-6 text-center text-muted-foreground text-sm">
            {t("noImages")}
          </p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3 p-3">
            {stacks.map((stack) => (
              <ImageTile
                key={stack.versions[0].file}
                onSelect={onSelect}
                projectPath={projectPath}
                stack={stack}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
