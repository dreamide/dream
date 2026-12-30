import { ArrowLeft, Check, Copy, Pencil, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { fetchApiBlob, getProjectFileRawUrl } from "@/lib/api-client";
import { copyImageToClipboard } from "@/lib/copy-image";
import { cn } from "@/lib/utils";
import { ProjectImage } from "../project-image";

const COPIED_FEEDBACK_MS = 2000;

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.matches("input, textarea, select"));

/** One image, large, with the collection's others below. */
export const ImageView = ({
  active,
  file,
  files,
  onClose,
  onDelete,
  onSelect,
  onUse,
  projectPath,
}: {
  active: boolean;
  file: string;
  /** Every image, in the gallery's order. */
  files: readonly string[];
  onClose: () => void;
  onDelete: (file: string) => void;
  onSelect: (file: string) => void;
  onUse: (file: string) => void;
  projectPath: string;
}) => {
  const t = useTranslations("imagine");
  const common = useTranslations("common");
  const viewerT = useTranslations("imageViewer");
  const selectedRef = useRef<HTMLButtonElement>(null);
  const [lastCopy, setLastCopy] = useState<{ file: string } | null>(null);
  const copied = lastCopy?.file === file;
  const copyLabel = viewerT(copied ? "copied" : "copyImage");

  useEffect(() => {
    if (!lastCopy) return;
    const timer = window.setTimeout(() => setLastCopy(null), COPIED_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [lastCopy]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls when another image is shown
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [file]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || isTyping(event.target)) return;
      if (event.key === "Escape") {
        onClose();
        return;
      }
      const step =
        event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
      const next = step ? files[files.indexOf(file) + step] : undefined;
      if (!next) return;
      event.preventDefault();
      onSelect(next);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, file, files, onClose, onSelect]);

  const copy = async () => {
    let url: string | null = null;
    try {
      const blob = await fetchApiBlob(getProjectFileRawUrl(projectPath, file));
      url = URL.createObjectURL(blob);
      await copyImageToClipboard(url);
      setLastCopy({ file });
    } catch (error) {
      setLastCopy(null);
      toast.error(viewerT("copyFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-1 ps-2 pe-12">
        <Button
          aria-label={t("backToGallery")}
          className="text-muted-foreground hover:text-foreground"
          onClick={onClose}
          size="icon-sm"
          title={t("backToGallery")}
          variant="ghost"
        >
          <ArrowLeft />
        </Button>
        <h2
          className="min-w-0 flex-1 truncate font-medium text-sm"
          title={file}
        >
          {file}
        </h2>
        <Button
          aria-label={common("edit")}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => onUse(file)}
          size="icon-sm"
          title={common("edit")}
          variant="ghost"
        >
          <Pencil />
        </Button>
        <Button
          aria-label={copyLabel}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => void copy()}
          size="icon-sm"
          title={copyLabel}
          variant="ghost"
        >
          {copied ? <Check /> : <Copy />}
        </Button>
        <Button
          aria-label={common("delete")}
          className="text-muted-foreground hover:text-foreground"
          onClick={() => onDelete(file)}
          size="icon-sm"
          title={common("delete")}
          variant="ghost"
        >
          <Trash2 />
        </Button>
      </header>
      <ProjectImage
        alt={file}
        className="min-h-0 w-full flex-1 px-4"
        filePath={file}
        projectPath={projectPath}
      />
      {files.length > 1 ? (
        <div className="flex shrink-0 gap-2 overflow-x-auto p-4">
          {files.map((other) => (
            <button
              aria-current={other === file ? "true" : undefined}
              aria-label={other}
              className={cn(
                "size-14 shrink-0 overflow-hidden rounded-md border outline-none focus-visible:ring-[3px] focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500",
                other === file
                  ? "border-foreground"
                  : "border-border opacity-70 hover:opacity-100",
              )}
              key={other}
              onClick={() => onSelect(other)}
              ref={other === file ? selectedRef : undefined}
              title={other}
              type="button"
            >
              <ProjectImage
                alt=""
                className="size-full"
                filePath={other}
                projectPath={projectPath}
              />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};
