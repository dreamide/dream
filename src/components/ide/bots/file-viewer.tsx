import {
  Download,
  ExternalLink,
  FileQuestion,
  MessageSquarePlus,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { lazy, Suspense, useMemo } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  ApiError,
  fetchApiBlob,
  getApiErrorMessage,
  getProjectFileRawUrl,
} from "@/lib/api-client";
import { getDesktopApi } from "@/lib/electron";
import type { ProjectConfig } from "@/types/ide";
import { ActionError } from "../action-error";
import { useOpenLocalPath } from "../connection/use-open-local-path";
import { isImageFile } from "../file-editor-session";
import { MaterialFileIcon } from "../material-file-icon";
import { ProjectImage } from "../project-image";
import { projectResourceKey, useProjectResource } from "../project-resources";
import { useFileDeleted } from "../use-file-deleted";
import { ChatFileProject } from "../use-open-project-file";

const FileCodeEditor = lazy(() => import("../file-code-editor"));
const MarkdownDocument = lazy(() => import("./markdown-document"));

const noop = () => {};

const Loading = () => (
  <div className="flex h-full items-center justify-center">
    <Spinner className="size-5 text-muted-foreground" />
  </div>
);

const Notice = ({ message }: { message: string }) => (
  <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-muted-foreground text-sm">
    <FileQuestion aria-hidden className="size-8" />
    {message}
  </div>
);

const FileText = ({
  active,
  file,
  projectPath,
}: {
  active: boolean;
  file: string;
  projectPath: string;
}) => {
  const t = useTranslations("chat");
  const panelsT = useTranslations("panels");
  const { data, error } = useProjectResource(
    projectResourceKey("projectFileText", projectPath, {
      params: { filePath: file },
    }),
    { active },
  );
  if (error !== undefined) {
    // Too large or binary: nothing went wrong, there is just nothing to show.
    return error instanceof ApiError &&
      (error.status === 413 || error.status === 415) ? (
      <Notice message={t("noFilePreview")} />
    ) : (
      <div className="p-4">
        <ActionError
          announce
          error={getApiErrorMessage(error, panelsT("failedToReadFile"))}
        />
      </div>
    );
  }
  if (!data) return <Loading />;
  return (
    <Suspense fallback={<Loading />}>
      {/\.(?:md|markdown)$/i.test(file) ? (
        <MarkdownDocument
          file={file}
          projectPath={projectPath}
          text={data.content}
        />
      ) : (
        <FileCodeEditor
          disabled
          filePath={file}
          key={file}
          lineEnding={data.lineEnding}
          onChange={noop}
          onSearchOpenChange={noop}
          searchRequest={0}
          value={data.content}
          wordWrap
        />
      )}
    </Suspense>
  );
};

/** One of a bot's files, to read beside the chat. */
export const FileViewer = ({
  active,
  file,
  onClose,
  onOpenFile,
  onUse,
  project,
}: {
  active: boolean;
  file: string;
  onClose: () => void;
  /** Follows a link to another of the bot's files. */
  onOpenFile: (file: string) => void;
  /** Mentions the file in the chat's message. */
  onUse: (file: string) => void;
  project: ProjectConfig;
}) => {
  const t = useTranslations("chat");
  const common = useTranslations("common");
  const imagine = useTranslations("imagine");
  const panelsT = useTranslations("panels");
  const openLocalPath = useOpenLocalPath();
  const projectPath = project.path;
  // Asked for just now: only a listing read since can say it is gone.
  const deleted = useFileDeleted(projectPath, file, true);
  const name = file.slice(file.lastIndexOf("/") + 1);
  const desktop = getDesktopApi();
  // The file is on this computer only when its Host is.
  const local = Boolean(desktop && !desktop.externalOrigin);
  const fileProject = useMemo(
    () => ({ openFile: onOpenFile, projectId: project.id, projectPath }),
    [onOpenFile, project.id, projectPath],
  );

  const download = async () => {
    try {
      const url = URL.createObjectURL(
        await fetchApiBlob(getProjectFileRawUrl(projectPath, file)),
      );
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    } catch (error) {
      toast.error(getApiErrorMessage(error, panelsT("failedToReadFile")));
    }
  };

  const actions = [
    { Icon: MessageSquarePlus, label: imagine("useInChat"), run: onUse },
    local
      ? {
          Icon: ExternalLink,
          label: common("open"),
          run: () => openLocalPath(`${projectPath}/${file}`, project.id),
        }
      : { Icon: Download, label: common("download"), run: download },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center gap-1 ps-4 pe-2">
        <MaterialFileIcon className="me-1 size-4 shrink-0" path={file} />
        <h2
          className="min-w-0 flex-1 truncate font-medium text-sm"
          title={file}
        >
          {name}
        </h2>
        {deleted
          ? null
          : actions.map(({ Icon, label, run }) => (
              <Button
                aria-label={label}
                className="text-muted-foreground hover:text-foreground"
                key={label}
                onClick={() => void run(file)}
                size="icon-sm"
                title={label}
                variant="ghost"
              >
                <Icon />
              </Button>
            ))}
        <Button
          aria-label={common("closePanel")}
          className="text-muted-foreground hover:text-foreground"
          onClick={onClose}
          size="icon-sm"
          title={common("closePanel")}
          variant="ghost"
        >
          <X />
        </Button>
      </header>
      <div className="min-h-0 flex-1 border-border border-t">
        {deleted ? (
          <Notice message={t("fileDeleted")} />
        ) : isImageFile(file) ? (
          <div className="flex h-full items-center justify-center p-4">
            <ProjectImage
              alt={name}
              className="size-full"
              filePath={file}
              preview
              projectPath={projectPath}
            />
          </div>
        ) : (
          <ChatFileProject.Provider value={fileProject}>
            <FileText active={active} file={file} projectPath={projectPath} />
          </ChatFileProject.Provider>
        )}
      </div>
    </div>
  );
};
