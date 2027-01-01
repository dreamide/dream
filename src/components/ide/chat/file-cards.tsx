import type { ChatMessageMetadata } from "@dream/protocol/agent-turn-contract.js";
import type { CheckpointChangesResponse } from "@dream/protocol/types/checkpoints.js";
import type { UIMessage } from "ai";
import { FileX } from "lucide-react";
import { useTranslations } from "next-intl";
import { useContext, useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, apiClient } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { isImageFile } from "../file-editor-session";
import { MaterialFileIcon } from "../material-file-icon";
import { ProjectImage } from "../project-image";
import { useFileDeleted } from "../use-file-deleted";
import { ChatFileViewer } from "../use-open-project-file";
import { madeFiles, mayHaveUnreportedFiles } from "./made-files";

const INITIAL_CARDS = 6;
const MORE_CARDS = 24;

type Changes = CheckpointChangesResponse["files"];

/**
 * What finished replies changed, by checkpoint. That never changes once the
 * checkpoint is complete, so a panel that mounts again asks for nothing.
 */
const settledChanges = new Map<string, Changes>();

/** The files a reply's checkpoint found changed; null until they are known. */
const useCheckpointFiles = (
  chatId: string,
  checkpointId: string | null,
  projectPath: string,
) => {
  const key = checkpointId
    ? JSON.stringify([projectPath, chatId, checkpointId])
    : null;
  const [loaded, setLoaded] = useState<{ key: string; files: Changes } | null>(
    null,
  );
  useEffect(() => {
    if (!key || !checkpointId || settledChanges.has(key)) return;
    let cancelled = false;
    apiClient.checkpointChanges({ chatId, checkpointId, projectPath }).then(
      ({ complete, files }) => {
        if (complete) settledChanges.set(key, files);
        if (!cancelled) setLoaded({ files, key });
      },
      (error) => {
        // Cleaned up, or another chat's (a branch's copied replies). Any
        // other failure is asked again when the panel next mounts. The
        // files the reply's own writes name still show.
        if (error instanceof ApiError && error.status === 404) {
          settledChanges.set(key, []);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [chatId, checkpointId, key, projectPath]);
  if (!key) return null;
  return settledChanges.get(key) ?? (loaded?.key === key ? loaded.files : null);
};

const FileCard = ({
  file,
  onOpen,
  projectPath,
  recent,
}: {
  file: string;
  onOpen: (file: string) => void;
  projectPath: string;
  recent: boolean;
}) => {
  const t = useTranslations("chat");
  const deleted = useFileDeleted(projectPath, file, recent);
  const slash = file.lastIndexOf("/");
  const name = file.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const details = deleted
    ? t("fileDeleted")
    : [
        dot > 0 ? name.slice(dot + 1).toUpperCase() : null,
        slash > 0 ? file.slice(0, slash) : null,
      ]
        .filter(Boolean)
        .join(" · ");

  return (
    <button
      className={cn(
        "flex w-64 max-w-full items-center gap-3 rounded-lg border border-border bg-background p-2 text-start outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500",
        deleted
          ? "border-dashed text-muted-foreground"
          : "hover:border-foreground/30 hover:bg-muted/50",
      )}
      disabled={deleted}
      onClick={() => onOpen(file)}
      title={file}
      type="button"
    >
      <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
        {deleted ? (
          <FileX aria-hidden className="size-5" />
        ) : isImageFile(file) ? (
          <ProjectImage
            alt=""
            className="size-full"
            filePath={file}
            projectPath={projectPath}
          />
        ) : (
          <MaterialFileIcon className="size-5" path={file} />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-sm">{name}</span>
        {details ? (
          <span className="block truncate text-muted-foreground text-xs">
            {details}
          </span>
        ) : null}
      </span>
    </button>
  );
};

/**
 * The files a finished reply made or changed. Shown where a workspace opens
 * them beside the chat (ChatFileViewer), and nowhere else.
 */
export const FileCards = ({
  chatId,
  isRunning,
  message,
  projectPath,
}: {
  chatId: string;
  isRunning: boolean;
  message: UIMessage;
  projectPath: string;
}) => {
  const t = useTranslations("aiElements");
  const openFile = useContext(ChatFileViewer);
  const [limit, setLimit] = useState(INITIAL_CARDS);
  // Seen being written: its files can be newer than the folder's listing.
  const [recent, setRecent] = useState(isRunning);
  if (isRunning && !recent) setRecent(true);

  const wanted = openFile !== null && !isRunning;
  const metadata = message.metadata as ChatMessageMetadata | undefined;
  const changes = useCheckpointFiles(
    chatId,
    wanted && mayHaveUnreportedFiles(message)
      ? (metadata?.checkpointId ?? null)
      : null,
    projectPath,
  );
  const files = useMemo(
    () => (wanted ? madeFiles(message, projectPath, changes) : []),
    [changes, message, projectPath, wanted],
  );
  if (!openFile || files.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {files.slice(0, limit).map((file) => (
        <FileCard
          file={file}
          key={file}
          onOpen={openFile}
          projectPath={projectPath}
          recent={recent}
        />
      ))}
      {files.length > limit ? (
        <Button
          onClick={() => setLimit((current) => current + MORE_CARDS)}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t("showMore")} ({files.length - limit})
        </Button>
      ) : null}
    </div>
  );
};
