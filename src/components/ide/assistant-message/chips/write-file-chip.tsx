import {
  getProjectRelativeFilePath,
  normalizePathForCompare,
} from "@dream/protocol/change-path.js";
import { ExternalLinkIcon, PenLineIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ai-elements/code-block";
import { Button } from "@/components/ui/button";
import { getApiErrorMessage } from "@/lib/api-client";
import type { ProjectScope } from "@/lib/project-resource-cache";
import { cn } from "@/lib/utils";
import type { ProjectGitChangeStatus } from "@/types/ide";
import {
  describeWrite,
  getChipToolKind,
  getCommandOutputText,
  getToolCallSource,
  isToolLikePart,
  type MessagePart,
} from "../../assistant-message-tools";
import { MaterialFileIcon } from "../../material-file-icon";
import { readProjectFileDiff } from "../../project-resources";
import { useOpenProjectFile } from "../../use-open-project-file";
import {
  ActionApproval,
  type ApprovalChipProps,
  ApprovalStatusLabel,
  buildWriteDiff,
  CHIP_DETAIL_HEADER_CLASSES,
  CHIP_ERROR_SUBTEXT_CLASSES,
  CHIP_SUBTEXT_CLASSES,
  ChipButton,
  ChipContent,
  getDiffStats,
  getToolChipState,
  getWriteFileStateLabel,
  inferLanguage,
  JsonBlock,
  normalizeEmbeddedLineNumbers,
  parseSingleDiff,
} from "../shared";
import { useChipExpansion } from "./use-chip-expansion";

const LazyIdeDiffViewer = lazy(() =>
  import("../../diff-viewer").then((module) => ({
    default: module.IdeDiffViewer,
  })),
);

const getWriteDiffCode = ({
  content,
  editNext,
  editPrevious,
  filePath,
  mode,
  previousContent,
  savedDiff,
}: {
  content: string | null;
  editNext: string | null;
  editPrevious: string | null;
  filePath: string | null;
  mode: string | null;
  previousContent: string | null;
  savedDiff: string | null;
}): string | null => {
  if (savedDiff) {
    return savedDiff;
  }
  if (!filePath) {
    return null;
  }
  if (previousContent !== null && content !== null) {
    return buildWriteDiff({ content, filePath, mode, previousContent });
  }
  if (editPrevious !== null && editNext !== null) {
    return buildWriteDiff({
      content: editNext,
      filePath,
      mode: null,
      previousContent: editPrevious,
    });
  }
  return null;
};

const getPathBasename = (filePath: string): string | null => {
  const basename = filePath.split(/[\\/]/).pop();
  return basename && basename.length > 0 ? basename : null;
};

const getDiffPathTargets = (
  filePath: string | null,
  projectRelativeFilePath: string | null,
) => {
  const targets = new Set<string>();

  for (const value of [projectRelativeFilePath, filePath]) {
    if (!value) {
      continue;
    }

    const normalized = normalizePathForCompare(value);
    if (normalized.length === 0) {
      continue;
    }

    targets.add(normalized);

    const basename = getPathBasename(value);
    if (basename && !normalized.includes("/")) {
      targets.add(normalizePathForCompare(basename));
    }
  }

  return [...targets];
};

const getDiffChunks = (outputText: string): string[] => {
  const markerPattern = /^diff --git |^Index: /gm;
  const markers = [...outputText.matchAll(markerPattern)];

  if (markers.length === 0) {
    return [];
  }

  return markers
    .map((marker, index) => {
      const start = marker.index ?? 0;
      const end =
        index + 1 < markers.length
          ? (markers[index + 1].index ?? 0)
          : undefined;
      return outputText.slice(start, end).trim();
    })
    .filter((chunk) => chunk.length > 0);
};

const commandOutputContainsDiffForFile = (
  outputText: string,
  filePath: string | null,
  projectRelativeFilePath: string | null,
): string | null => {
  const targets = getDiffPathTargets(filePath, projectRelativeFilePath);
  if (targets.length === 0) {
    return null;
  }

  for (const chunk of getDiffChunks(outputText)) {
    const normalizedChunk = normalizePathForCompare(chunk);
    if (targets.some((target) => normalizedChunk.includes(target))) {
      return chunk;
    }
  }

  return null;
};

const findSiblingCommandDiff = ({
  filePath,
  messageParts,
  partIndex,
  projectRelativeFilePath,
}: {
  filePath: string | null;
  messageParts?: readonly (MessagePart | null)[];
  partIndex?: number;
  projectRelativeFilePath: string | null;
}): string | null => {
  if (!messageParts || partIndex === undefined) {
    return null;
  }

  const followingParts = messageParts.slice(partIndex + 1);
  const precedingParts = messageParts.slice(0, partIndex).reverse();

  for (const part of [...followingParts, ...precedingParts]) {
    if (!part || getChipToolKind(part) !== "command") {
      continue;
    }

    const outputText = isToolLikePart(part)
      ? getCommandOutputText(getToolCallSource(part))
      : null;
    if (!outputText) {
      continue;
    }

    const diff = commandOutputContainsDiffForFile(
      outputText,
      filePath,
      projectRelativeFilePath,
    );
    if (diff) {
      return diff;
    }
  }

  return null;
};

const inferProjectGitStatus = (
  status: string | null,
): ProjectGitChangeStatus => {
  const normalizedStatus = status?.toLowerCase() ?? "";

  if (normalizedStatus.includes("add") || normalizedStatus.includes("create")) {
    return "added";
  }
  if (
    normalizedStatus.includes("delete") ||
    normalizedStatus.includes("remove")
  ) {
    return "deleted";
  }
  if (normalizedStatus.includes("rename")) {
    return "renamed";
  }
  if (normalizedStatus.includes("copy")) {
    return "copied";
  }
  if (normalizedStatus.includes("untracked")) {
    return "untracked";
  }

  return "modified";
};

const getChangeStateLabel = (status: string | null) => {
  const normalizedStatus = status?.toLowerCase() ?? "";

  if (normalizedStatus.includes("add") || normalizedStatus.includes("create")) {
    return "created";
  }
  if (
    normalizedStatus.includes("delete") ||
    normalizedStatus.includes("remove")
  ) {
    return "deleted";
  }
  if (normalizedStatus.includes("rename")) {
    return "renamed";
  }
  if (
    normalizedStatus.includes("update") ||
    normalizedStatus.includes("modify")
  ) {
    return "modified";
  }

  return null;
};

const WRITE_CHIP_PREVIEW_CLASSES = "max-h-96 overflow-auto";
const WRITE_CHIP_HEADER_CLASSES = cn(
  CHIP_DETAIL_HEADER_CLASSES,
  "sticky top-0 z-10 bg-background",
);

function useWriteGitDiff(
  project: ProjectScope | null,
  filePath: string | null,
  changeStatus: ReturnType<typeof describeWrite>["changeStatus"],
) {
  const assistantT = useTranslations("assistant");
  const uiT = useTranslations("ui");
  const [result, setResult] = useState<{
    project: ProjectScope;
    filePath: string;
    diff?: string;
    error?: string;
  } | null>(null);
  const hostId = project?.hostId;
  const projectPath = project?.projectPath;
  const current =
    result &&
    result.project.hostId === hostId &&
    result.project.projectPath === projectPath &&
    result.filePath === filePath
      ? result
      : null;
  useEffect(() => {
    if (!hostId || !projectPath || !filePath || current) return;
    const scope = { hostId, projectPath };
    const controller = new AbortController();
    const { signal } = controller;
    void readProjectFileDiff(
      scope,
      filePath,
      inferProjectGitStatus(changeStatus),
      signal,
    ).then(
      ({ diff }) => {
        if (!signal.aborted) setResult({ project: scope, filePath, diff });
      },
      (error: unknown) => {
        if (!signal.aborted)
          setResult({
            project: scope,
            filePath,
            error: getApiErrorMessage(
              error,
              assistantT("failedToLoadDiff"),
              () => uiT("requestFailed"),
            ),
          });
      },
    );
    return () => controller.abort();
  }, [hostId, projectPath, filePath, changeStatus, current, assistantT, uiT]);
  return {
    fetchedGitDiffCode: current?.diff?.trim() ? current.diff : null,
    currentGitDiffError: current?.error ?? null,
    loading: Boolean(project && filePath && !current),
  };
}

function WriteFilePreviewHeader({
  headerFilePath,
  filename,
  canOpenFile,
  handleOpenFile,
  copyText,
}: {
  headerFilePath: string;
  filename: string;
  canOpenFile: boolean;
  handleOpenFile: () => void;
  copyText?: string;
}) {
  const assistantT = useTranslations("assistant");
  return (
    <CodeBlockHeader className={WRITE_CHIP_HEADER_CLASSES}>
      <CodeBlockTitle className="min-w-0 flex-1 overflow-hidden">
        <MaterialFileIcon className="size-3.5" path={headerFilePath} />
        <CodeBlockFilename
          className="block min-w-0 flex-1 truncate"
          title={headerFilePath}
        >
          {headerFilePath}
        </CodeBlockFilename>
      </CodeBlockTitle>
      <CodeBlockActions className="shrink-0">
        <Button
          aria-label={assistantT("openNamedInFiles", {
            name: filename,
          })}
          className="shrink-0"
          disabled={!canOpenFile}
          onClick={handleOpenFile}
          size="icon-xs"
          title={assistantT("openInFiles")}
          type="button"
          variant="ghost"
        >
          <ExternalLinkIcon className="size-3.5" />
        </Button>
        <CodeBlockCopyButton text={copyText} />
      </CodeBlockActions>
    </CodeBlockHeader>
  );
}

type WriteFileProps = ApprovalChipProps & {
  /**
   * The message's parts, at their indexes, where a command's output may
   * hold this write's diff. Only the command parts need be there; any other
   * may be null.
   */
  messageParts?: readonly (MessagePart | null)[];
  partIndex?: number;
};

// Prefer the tool's own diff, then a sibling command, then Git on the Host.
function useWritePreview(
  { part, messageParts, partIndex }: WriteFileProps,
  isRunning: boolean,
) {
  const {
    changeStatus,
    content,
    diff: savedDiff,
    edit,
    filename: namedFile,
    mode,
    outputMessage,
    path: filePath,
    previousContent,
  } = describeWrite(getToolCallSource(part));
  const {
    canOpen: canOpenFile,
    open: handleOpenFile,
    project,
  } = useOpenProjectFile(filePath);
  const projectRelativeFilePath = getProjectRelativeFilePath(
    filePath,
    project?.projectPath,
  );
  const filename = namedFile ?? "file";
  const headerFilePath = projectRelativeFilePath ?? filePath ?? filename;

  // describeWrite returns a new `edit` object each render, so key on its text.
  const editPrevious = edit?.previous ?? null;
  const editNext = edit?.next ?? null;
  const diffCode = useMemo(
    () =>
      isRunning
        ? null
        : getWriteDiffCode({
            content,
            editNext,
            editPrevious,
            filePath,
            mode,
            previousContent,
            savedDiff,
          }),
    [
      content,
      editNext,
      editPrevious,
      filePath,
      isRunning,
      mode,
      previousContent,
      savedDiff,
    ],
  );
  const siblingCommandDiffCode = useMemo(
    () =>
      isRunning || diffCode !== null
        ? null
        : findSiblingCommandDiff({
            filePath,
            messageParts,
            partIndex,
            projectRelativeFilePath,
          }),
    [
      diffCode,
      filePath,
      isRunning,
      messageParts,
      partIndex,
      projectRelativeFilePath,
    ],
  );
  const { fetchedGitDiffCode, currentGitDiffError, loading } = useWriteGitDiff(
    project,
    !isRunning && !diffCode && !siblingCommandDiffCode
      ? projectRelativeFilePath
      : null,
    changeStatus,
  );
  const displayDiffCode =
    diffCode ?? siblingCommandDiffCode ?? fetchedGitDiffCode;
  const isFetchedGitDiffCode =
    fetchedGitDiffCode !== null && displayDiffCode === fetchedGitDiffCode;

  const headerProps = { headerFilePath, filename, canOpenFile, handleOpenFile };
  const parsedDiff = useMemo(
    () =>
      !isRunning && displayDiffCode
        ? parseSingleDiff(displayDiffCode, filePath)
        : null,
    [displayDiffCode, filePath, isRunning],
  );
  const showAddedFileContents =
    !isFetchedGitDiffCode &&
    !!parsedDiff &&
    parsedDiff.type === "new" &&
    parsedDiff.deletionLines.length === 0;
  const addedFileContents = showAddedFileContents
    ? parsedDiff.additionLines.join("")
    : null;
  const writeFileStateLabel =
    getWriteFileStateLabel(parsedDiff, mode, previousContent) ??
    getChangeStateLabel(changeStatus);
  const writeDiffStats = getDiffStats(parsedDiff);

  return {
    content,
    filePath,
    filename,
    projectRelativeFilePath,
    displayDiffCode,
    parsedDiff,
    addedFileContents,
    writeFileStateLabel,
    writeDiffStats,
    headerProps,
    currentGitDiffError,
    loading,
    outputMessage,
    output: part.output,
  } as const;
}

type Preview = ReturnType<typeof useWritePreview>;

function WritePreviewCode({ preview }: { preview: Preview }) {
  const assistantT = useTranslations("assistant");
  const {
    headerProps,
    displayDiffCode,
    parsedDiff,
    addedFileContents,
    content,
    filePath,
    filename,
  } = preview;
  if (displayDiffCode !== null && addedFileContents === null && parsedDiff) {
    return (
      <div className="max-h-96 overflow-auto rounded-md border bg-background text-xs">
        <WriteFilePreviewHeader {...headerProps} copyText={displayDiffCode} />
        <Suspense
          fallback={
            <p className="px-3 py-2 text-muted-foreground text-xs">
              {assistantT("loadingDiff")}
            </p>
          }
        >
          <LazyIdeDiffViewer fileDiff={parsedDiff} />
        </Suspense>
      </div>
    );
  }

  const rawPatch = displayDiffCode !== null && addedFileContents === null;
  const normalized =
    displayDiffCode === null && content !== null
      ? normalizeEmbeddedLineNumbers(content)
      : null;
  const code =
    addedFileContents ?? displayDiffCode ?? normalized?.code ?? content ?? "";
  return (
    <CodeBlock
      className={WRITE_CHIP_PREVIEW_CLASSES}
      code={code}
      language={rawPatch ? "diff" : inferLanguage(filePath ?? filename)}
      {...(rawPatch
        ? {}
        : {
            showLineNumbers: true,
            startingLineNumber: normalized?.startingLineNumber ?? 1,
          })}
      style={{ contentVisibility: "visible" }}
    >
      <WriteFilePreviewHeader {...headerProps} />
    </CodeBlock>
  );
}

function WritePreview({ preview }: { preview: Preview }) {
  const assistantT = useTranslations("assistant");
  const {
    filePath,
    content,
    displayDiffCode,
    loading,
    currentGitDiffError,
    projectRelativeFilePath,
    writeFileStateLabel,
    outputMessage,
    output,
  } = preview;
  if (filePath && (displayDiffCode !== null || content !== null))
    return (
      <div>
        <WritePreviewCode preview={preview} />
      </div>
    );
  let message: ReactNode;
  if (loading) message = assistantT("loadingDiff");
  else if (currentGitDiffError)
    message = assistantT("diffUnavailable", { error: currentGitDiffError });
  else if (projectRelativeFilePath)
    message = (
      <>
        {writeFileStateLabel
          ? assistantT("writeStateFile", {
              file: projectRelativeFilePath,
              state: assistantT(`writeState.${writeFileStateLabel}`),
            })
          : assistantT("changedFile", {
              file: projectRelativeFilePath,
            })}{" "}
        {assistantT("noWriteDiff")}
      </>
    );
  else if (outputMessage) message = outputMessage;
  else return output != null ? <JsonBlock value={output} /> : null;
  return (
    <p className="rounded-md bg-surface-50 dark:bg-surface-900 px-3 py-2 text-muted-foreground text-xs">
      {message}
    </p>
  );
}

export const WriteFileChip = (props: WriteFileProps) => {
  const { defaultExpanded = false, part, onToolApproval } = props;
  const assistantT = useTranslations("assistant");
  const uiT = useTranslations("ui");
  const [expanded, setExpanded] = useChipExpansion(defaultExpanded);
  const output = part.output;
  const { state, isRunning, hasError, isApprovalRequested } =
    getToolChipState(part);

  const preview = useWritePreview(props, isRunning);
  const {
    filename,
    displayDiffCode,
    content,
    currentGitDiffError,
    projectRelativeFilePath,
    filePath,
    writeFileStateLabel,
    writeDiffStats,
  } = preview;
  const hasOutput = output != null;
  const canExpand =
    !isApprovalRequested &&
    (hasError ||
      displayDiffCode !== null ||
      content !== null ||
      hasOutput ||
      !!projectRelativeFilePath ||
      !!currentGitDiffError);
  const displayFilename =
    filename === "file" && isRunning ? uiT("writing") : filename;
  const showFileDetails = expanded && canExpand;

  return (
    <div className={expanded || isApprovalRequested ? "w-full" : undefined}>
      <div
        className={cn(
          "flex items-center gap-2",
          expanded && "w-full justify-between",
        )}
      >
        <ChipButton
          pending={isRunning || isApprovalRequested}
          hasError={hasError}
          canExpand={canExpand}
          expanded={expanded}
          onExpandedChange={setExpanded}
          aria-label={displayFilename}
          tone="violet"
        >
          <PenLineIcon className="size-3.5 shrink-0" />
          {!isRunning ? (
            <>
              <span className="max-w-48 truncate font-medium">
                {displayFilename}
              </span>
              {writeDiffStats ? (
                <span className={CHIP_SUBTEXT_CLASSES}>
                  {assistantT("lineCount", {
                    count: writeDiffStats.additions + writeDiffStats.deletions,
                  })}
                </span>
              ) : writeFileStateLabel ? (
                <span className={CHIP_SUBTEXT_CLASSES}>
                  {assistantT(`writeState.${writeFileStateLabel}`)}
                </span>
              ) : null}
              {hasError ? (
                <span className={CHIP_ERROR_SUBTEXT_CLASSES}>
                  {assistantT("error")}
                </span>
              ) : null}
            </>
          ) : null}
        </ChipButton>
        <div
          className={cn(
            "flex shrink-0 items-center gap-2",
            expanded || isApprovalRequested ? "ml-auto" : "hidden",
          )}
        >
          {showFileDetails && writeDiffStats ? (
            <span className="flex shrink-0 items-center gap-1 font-medium text-xs">
              <span className="text-emerald-500">
                +{writeDiffStats.additions}
              </span>
              <span className="text-rose-500">-{writeDiffStats.deletions}</span>
            </span>
          ) : null}
          <ApprovalStatusLabel approval={part.approval} state={state} />
        </div>
      </div>
      <ActionApproval
        approval={part.approval}
        className="mt-2"
        onToolApproval={onToolApproval}
        state={state}
      >
        <span>
          {assistantT("allowWritingTo")}{" "}
          <code className="rounded bg-surface-50 dark:bg-surface-900 px-1 py-0.5 text-xs">
            {filePath ?? assistantT("file")}
          </code>
          ?
        </span>
      </ActionApproval>
      {showFileDetails ? (
        <ChipContent hasError={hasError} tone="violet">
          {/* Error */}
          {hasError ? (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap rounded-md bg-destructive-surface p-3 text-destructive text-xs">
              {part.errorText}
            </pre>
          ) : null}

          <WritePreview preview={preview} />
        </ChipContent>
      ) : null}
    </div>
  );
};
