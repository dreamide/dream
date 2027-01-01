import { MessageSquarePlus, SquareSplitHorizontal, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CopyProjectImageButton } from "../copy-project-image-button";
import { ImageViewer } from "../image-viewer";
import { ProjectImage } from "../project-image";
import { ImageEditor, useImageEditState } from "./image-editor";
import type { ImageStack } from "./image-stacks";

/** A collection's image in the viewer, with its versions and a box to ask for the next one. */
export const ImageView = ({
  chatId,
  dialog,
  file,
  next,
  onClose,
  onDelete,
  onOpenChat,
  onSelect,
  onUse,
  previous,
  projectId,
  projectPath,
  stack,
}: {
  /** The chat that makes the edits; null while there is none. */
  chatId: string | null;
  /** A dialog over the viewer. */
  dialog: ReactNode;
  file: string;
  /** The images beside this one in the gallery. */
  next: string | null;
  onClose: () => void;
  onDelete: (file: string) => void;
  onOpenChat: () => void;
  onSelect: (file: string) => void;
  /** Mentions the image in the chat's message. */
  onUse: (file: string) => void;
  previous: string | null;
  projectId: string;
  projectPath: string;
  stack: ImageStack;
}) => {
  const t = useTranslations("imagine");
  const common = useTranslations("common");
  const selectedRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [draftKey, setDraftKey] = useState(0);
  const [comparing, setComparing] = useState(false);
  const { versions } = stack;
  const index = versions.findIndex((version) => version.file === file);
  const { madeFrom = null, prompt = null } = versions[index] ?? {};
  const source = madeFrom === null ? null : versions[madeFrom - 1].file;

  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls when another image is shown
  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "nearest" });
    setComparing(false);
  }, [file]);

  // A change described for one image is not meant for the next one shown.
  const lastFile = useRef(file);
  useEffect(() => {
    if (!versions.some((version) => version.file === lastFile.current))
      setDraftKey((key) => key + 1);
    lastFile.current = file;
  }, [file, versions]);

  return (
    <ImageViewer
      actions={
        <>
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
          <CopyProjectImageButton
            className="text-muted-foreground hover:text-foreground"
            file={file}
            projectPath={projectPath}
            size="icon-sm"
            variant="ghost"
          />
          <Button
            aria-label={t("useInChat")}
            className="text-muted-foreground hover:text-foreground"
            onClick={() => onUse(file)}
            size="icon-sm"
            title={t("useInChat")}
            variant="ghost"
          >
            <MessageSquarePlus />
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
          {dialog}
        </>
      }
      aside={
        versions.length > 1 ? (
          <fieldset
            aria-label={t("versions")}
            className="flex w-20 shrink-0 flex-col items-center gap-2 overflow-y-auto py-2"
          >
            {versions
              .map((version, position) => {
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
              })
              .reverse()}
          </fieldset>
        ) : null
      }
      comparing={comparing ? source : null}
      file={file}
      inputRef={inputRef}
      newer={versions[index + 1]?.file ?? null}
      next={next}
      older={versions[index - 1]?.file ?? null}
      onClose={onClose}
      onShow={onSelect}
      previous={previous}
      projectPath={projectPath}
    >
      <div className="mx-auto flex w-full max-w-[700px] shrink-0 flex-col pb-2">
        {prompt ? (
          <p
            className="line-clamp-2 shrink-0 break-words px-4 pt-2 text-center text-sm"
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
            chatId={chatId}
            file={file}
            inputRef={inputRef}
            key={draftKey}
            onOpenChat={onOpenChat}
            onSelect={onSelect}
            projectId={projectId}
            versions={versions}
          />
        ) : null}
      </div>
    </ImageViewer>
  );
};

/** The edit box, which shows a new version once it is made. */
const EditBox = ({
  chatId,
  file,
  inputRef,
  onOpenChat,
  onSelect,
  projectId,
  versions,
}: {
  chatId: string;
  file: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onOpenChat: () => void;
  onSelect: (file: string) => void;
  projectId: string;
  versions: ImageStack["versions"];
}) => {
  const files = useMemo(() => versions.map((item) => item.file), [versions]);
  const state = useImageEditState({ active: true, chatId, files });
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
      onOpenChat={onOpenChat}
      projectId={projectId}
      state={state}
    />
  );
};
