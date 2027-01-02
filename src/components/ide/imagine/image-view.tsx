import { Ellipsis, History, MessageSquareShare, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { CopyProjectImageButton } from "../copy-project-image-button";
import { ImageViewer } from "../image-viewer";
import { ProjectImage } from "../project-image";
import {
  CollectionFilmstrip,
  type FilmstripPreview,
} from "./collection-filmstrip";
import { ImageEditor, useImageEditState } from "./image-editor";
import type { ImageStack } from "./image-stacks";

function showSelectedVersion(node: HTMLButtonElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

/** A collection's image in the viewer, with its versions and a box to ask for the next one. */
export const ImageView = ({
  chat,
  dialog,
  file,
  next,
  onClose,
  onDelete,
  onOpenChat,
  onSelect,
  onUse,
  previous,
  project,
  stack,
  stacks,
}: {
  /** The chat that makes the edits; null while there is none. */
  chat: ChatConfig | null;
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
  project: ProjectConfig;
  stack: ImageStack;
  stacks: readonly ImageStack[];
}) => {
  const t = useTranslations("imagine");
  const projectPath = project.path;
  const common = useTranslations("common");
  const [history, setHistory] = useState(false);
  const [preview, setPreview] = useState<FilmstripPreview | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [draftKey, setDraftKey] = useState(0);
  const { versions } = stack;
  const index = versions.findIndex((version) => version.file === file);
  const { madeFrom = null, prompt = null } = versions[index] ?? {};
  const source = madeFrom === null ? null : versions[madeFrom - 1].file;

  const versionLabel = (position: number) =>
    position === 0 ? t("original") : t("version", { number: position + 1 });

  // A change described for one image is not meant for the next one shown.
  const lastFile = useRef(file);
  useLayoutEffect(() => {
    if (!versions.some((version) => version.file === lastFile.current))
      setDraftKey((key) => key + 1);
    lastFile.current = file;
    setPreview(null);
  }, [file, versions]);

  return (
    <ImageViewer
      collection={{
        prompt,
        preview:
          preview && stacks.some((item) => item.latest === preview.file)
            ? preview
            : null,
        clearPreview: () => setPreview(null),
        strip: stacks.length > 1 && (
          <CollectionFilmstrip
            stacks={stacks}
            stack={stack}
            onSelect={onSelect}
            projectPath={projectPath}
            onPreview={setPreview}
          />
        ),
      }}
      actions={
        <>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t("useInChat")}
            onClick={() => onUse(file)}
            title={t("useInChat")}
          >
            <MessageSquareShare />
          </Button>
          <CopyProjectImageButton
            file={file}
            projectPath={projectPath}
            size="icon-sm"
            variant="ghost"
          />
          {versions.length > 1 && (
            <Button
              aria-expanded={history}
              aria-label={t("history")}
              aria-description={String(versions.length)}
              title={t("history")}
              onClick={() => setHistory(!history)}
              variant="ghost"
              size="sm"
              className="tabular-nums"
            >
              <History />
              <span className="max-[1120px]:hidden">{t("history")}</span>
              <span className="rounded-full bg-foreground/10 px-1.5 text-[10px] leading-4">
                {versions.length}
              </span>
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={common("more")}
                  aria-label={common("more")}
                />
              }
            >
              <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-max">
              <DropdownMenuItem
                onClick={() => onDelete(file)}
                variant="destructive"
              >
                <Trash2 />
                {common("delete")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          {dialog}
        </>
      }
      aside={
        history && versions.length > 1 ? (
          <fieldset
            aria-label={t("versions")}
            className="flex w-60 min-w-0 shrink-0 flex-col gap-1 overflow-y-auto p-2 max-sm:w-20"
          >
            {versions
              .map((version, position) => {
                const current = version.file === file;
                const label = versionLabel(position);
                const from = version.madeFrom;
                const origin =
                  from !== null && from !== position
                    ? t("fromVersion", { number: from })
                    : null;
                return (
                  <button
                    aria-current={current || undefined}
                    className={cn(
                      "flex shrink-0 items-center gap-2 rounded-xl p-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary",
                      current
                        ? "bg-background/80 shadow-sm"
                        : "hover:bg-background/45",
                    )}
                    key={version.file}
                    onClick={() => onSelect(version.file)}
                    ref={current ? showSelectedVersion : undefined}
                    title={[label, origin, version.prompt]
                      .filter(Boolean)
                      .join(" · ")}
                    type="button"
                  >
                    <ProjectImage
                      alt=""
                      className="size-12 shrink-0 rounded-md object-cover"
                      filePath={version.file}
                      projectPath={projectPath}
                    />
                    <span className="min-w-0 max-sm:sr-only">
                      <span className="font-medium">{label}</span>
                      {origin && (
                        <span className="text-muted-foreground">
                          {" "}
                          · {origin}
                        </span>
                      )}
                      {version.prompt && (
                        <span className="mt-1 line-clamp-2 break-words text-muted-foreground">
                          {version.prompt}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })
              .reverse()}
          </fieldset>
        ) : null
      }
      comparison={
        source && madeFrom !== null
          ? {
              file: source,
              label: versionLabel(madeFrom - 1),
              shownLabel: versionLabel(index),
            }
          : null
      }
      file={file}
      stackId={versions[0]?.file}
      version={versions.length > 1 ? versionLabel(index) : undefined}
      inputRef={inputRef}
      newer={versions[index + 1]?.file ?? null}
      next={next}
      older={versions[index - 1]?.file ?? null}
      onClose={onClose}
      onShow={onSelect}
      previous={previous}
      projectPath={projectPath}
    >
      {chat ? (
        <EditBox
          chat={chat}
          file={file}
          inputRef={inputRef}
          key={`${chat.id}:${draftKey}`}
          onOpenChat={onOpenChat}
          onSelect={onSelect}
          project={project}
          versions={versions}
        />
      ) : null}
    </ImageViewer>
  );
};

/** The edit box, which shows a new version once it is made. */
const EditBox = ({
  chat,
  file,
  inputRef,
  onOpenChat,
  onSelect,
  project,
  versions,
}: {
  chat: ChatConfig;
  file: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onOpenChat: () => void;
  onSelect: (file: string) => void;
  project: ProjectConfig;
  versions: ImageStack["versions"];
}) => {
  const files = useMemo(() => versions.map((item) => item.file), [versions]);
  const state = useImageEditState({ active: true, chatId: chat.id, files });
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
      chat={chat}
      file={file}
      inputRef={inputRef}
      onOpenChat={onOpenChat}
      project={project}
      state={state}
    />
  );
};
