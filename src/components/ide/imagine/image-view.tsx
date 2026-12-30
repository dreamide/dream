import {
  ArrowLeft,
  Check,
  Copy,
  SquareSplitHorizontal,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { fetchApiBlob, getProjectFileRawUrl } from "@/lib/api-client";
import { copyImageToClipboard } from "@/lib/copy-image";
import { cn } from "@/lib/utils";
import { ProjectImage } from "../project-image";
import { ImageEditor, useImageEditState } from "./image-editor";
import type { ImageStack } from "./image-stacks";

const COPIED_FEEDBACK_MS = 2000;

/** Whether a key pressed on `target` is for a field or an open dialog. */
const takesKeys = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.matches("input, textarea, select") ||
    target.closest('[role="dialog"], [role="alertdialog"]') !== null);

/** One image, large, with its versions and a box to ask for the next one. */
export const ImageView = ({
  active,
  chatId,
  editFocus,
  file,
  onClose,
  onDelete,
  onSelect,
  onStep,
  projectId,
  projectPath,
  stack,
}: {
  active: boolean;
  /** The chat that makes the edits; null while there is none. */
  chatId: string | null;
  /** Changes when the edit box should take the caret; 0 leaves it. */
  editFocus: number;
  file: string;
  onClose: () => void;
  onDelete: (file: string) => void;
  onSelect: (file: string) => void;
  /** Shows the image after (1) or before (-1) this one in the gallery. */
  onStep: (step: 1 | -1) => void;
  projectId: string;
  projectPath: string;
  stack: ImageStack;
}) => {
  const t = useTranslations("imagine");
  const common = useTranslations("common");
  const viewerT = useTranslations("imageViewer");
  const selectedRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [draftKey, setDraftKey] = useState(0);
  const [comparing, setComparing] = useState(false);
  const [lastCopy, setLastCopy] = useState<{ file: string } | null>(null);
  const copied = lastCopy?.file === file;
  const copyLabel = viewerT(copied ? "copied" : "copyImage");
  const { versions } = stack;
  const index = versions.findIndex((version) => version.file === file);
  const { madeFrom = null, prompt = null } = versions[index] ?? {};
  const source = madeFrom === null ? null : versions[madeFrom - 1].file;

  useEffect(() => {
    if (!lastCopy) return;
    const timer = window.setTimeout(
      () => setLastCopy(null),
      COPIED_FEEDBACK_MS,
    );
    return () => window.clearTimeout(timer);
  }, [lastCopy]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls when another image is shown
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "nearest", inline: "center" });
    setComparing(false);
  }, [file]);

  useEffect(() => {
    if (editFocus) inputRef.current?.focus();
  }, [editFocus]);

  // A change described for one image is not meant for the next one shown.
  const lastFile = useRef(file);
  useEffect(() => {
    if (!versions.some((version) => version.file === lastFile.current))
      setDraftKey((key) => key + 1);
    lastFile.current = file;
  }, [file, versions]);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || takesKeys(event.target)) return;
      if (event.key === "Escape") onClose();
      else if (event.key === "ArrowRight") onStep(1);
      else if (event.key === "ArrowLeft") onStep(-1);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, onClose, onStep]);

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
        {source ? (
          <Button
            aria-label={t("compare")}
            aria-pressed={comparing}
            className="text-muted-foreground hover:text-foreground"
            onBlur={() => setComparing(false)}
            onKeyDown={(event) => {
              if (event.key !== " " && event.key !== "Enter") return;
              event.preventDefault();
              setComparing(true);
            }}
            onKeyUp={() => setComparing(false)}
            onPointerCancel={() => setComparing(false)}
            onPointerDown={() => setComparing(true)}
            onPointerLeave={() => setComparing(false)}
            onPointerUp={() => setComparing(false)}
            size="icon-sm"
            title={t("compare")}
            variant="ghost"
          >
            <SquareSplitHorizontal />
          </Button>
        ) : null}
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
      <div className="relative min-h-0 flex-1">
        <ProjectImage
          alt={file}
          className={cn("size-full px-4", comparing && "invisible")}
          filePath={file}
          preview
          projectPath={projectPath}
        />
        {source ? (
          // Loaded ahead, so it shows at once.
          <ProjectImage
            alt={comparing ? source : ""}
            className={cn(
              "pointer-events-none absolute inset-0 size-full px-4",
              !comparing && "invisible",
            )}
            filePath={source}
            projectPath={projectPath}
          />
        ) : null}
      </div>
      {versions.length > 1 ? (
        <fieldset
          aria-label={t("versions")}
          className="flex shrink-0 gap-2 overflow-x-auto px-4 pt-4"
        >
          {versions.map((version, position) => {
            const label = [
              position === 0
                ? t("original")
                : t("version", { number: position + 1 }),
              version.prompt,
            ]
              .filter(Boolean)
              .join(": ");
            const current = version.file === file;
            return (
              <button
                aria-current={current ? "true" : undefined}
                aria-label={label}
                className={cn(
                  "relative size-14 shrink-0 overflow-hidden rounded-md border outline-none focus-visible:ring-[3px] focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500",
                  current
                    ? "border-foreground"
                    : "border-border opacity-70 hover:opacity-100",
                )}
                key={version.file}
                onClick={() => onSelect(version.file)}
                ref={current ? selectedRef : undefined}
                title={label}
                type="button"
              >
                <ProjectImage
                  alt=""
                  className="size-full"
                  filePath={version.file}
                  projectPath={projectPath}
                />
                <span className="absolute end-0.5 bottom-0.5 rounded bg-background px-1 text-[10px] text-foreground leading-4">
                  {position + 1}
                </span>
              </button>
            );
          })}
        </fieldset>
      ) : null}
      {prompt ? (
        <p
          className="line-clamp-2 shrink-0 break-words px-4 pt-2 text-sm"
          title={prompt}
        >
          {prompt}
          {madeFrom !== null && madeFrom !== index ? (
            <span className="text-muted-foreground">
              {" · "}
              {t("fromVersion", { number: madeFrom })}
            </span>
          ) : null}
        </p>
      ) : null}
      {chatId ? (
        <EditBox
          active={active}
          chatId={chatId}
          file={file}
          inputRef={inputRef}
          key={draftKey}
          onSelect={onSelect}
          projectId={projectId}
          versions={versions}
        />
      ) : null}
    </div>
  );
};

/** The edit box, which shows a new version once it is made. */
const EditBox = ({
  active,
  chatId,
  file,
  inputRef,
  onSelect,
  projectId,
  versions,
}: {
  active: boolean;
  chatId: string;
  file: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onSelect: (file: string) => void;
  projectId: string;
  versions: ImageStack["versions"];
}) => {
  const files = useMemo(() => versions.map((item) => item.file), [versions]);
  const state = useImageEditState({ active, chatId, files });
  const { edit, running } = state;
  // Only an edit seen being made: one made earlier was already looked at.
  const watched = useRef<string | null>(null);
  useEffect(() => {
    if (running && edit && edit.made.length === 0) watched.current = edit.id;
    if (!edit || watched.current !== edit.id) return;
    const made = edit.made.find((version) => files.includes(version));
    if (!made) return;
    watched.current = null;
    // Someone looking at another version meanwhile stays there.
    if (edit.file === file) onSelect(made);
  }, [edit, file, files, onSelect, running]);

  return (
    <ImageEditor
      chatId={chatId}
      file={file}
      inputRef={inputRef}
      projectId={projectId}
      state={state}
    />
  );
};
