import { parsePatchFiles, type SelectedLineRange } from "@pierre/diffs";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent } from "@/components/ui/collapsible";
import type { ProjectGitStatusEntry } from "@/types/ide";
import type { DiffViewMode } from "../changes";
import { FileChangeHeader } from "../changes/file-change-header";
import { DiffViewModeToggle } from "../diff-view-mode-toggle";
import { IdeDiffViewer } from "../diff-viewer";
import { WordWrapToggle } from "../word-wrap-toggle";
import { type PrComment, type PrFile, usePrPage } from "./api";
import {
  Comment,
  Composer,
  draftKey,
  PageFooter,
  type SectionProps,
} from "./discussion";

function parsePullRequestDiff(file: PrFile) {
  if (!file.patch) return null;
  try {
    // GitHub supplies hunks only. Use fixed header paths so unusual filenames
    // cannot be interpreted as patch syntax; restore the real names afterwards.
    const header = [
      "diff --git a/file b/file",
      ...(file.status === "added"
        ? ["new file mode 100644"]
        : file.status === "removed"
          ? ["deleted file mode 100644"]
          : []),
      file.status === "added" ? "--- /dev/null" : "--- a/file",
      file.status === "removed" ? "+++ /dev/null" : "+++ b/file",
    ].join("\n");
    const diff = parsePatchFiles(
      `${header}\n${file.patch}\n`,
      undefined,
      true,
    )[0]?.files[0];
    if (!diff?.hunks.length) return null;
    return {
      ...diff,
      name: file.filename,
      prevName:
        file.previous_filename ??
        (file.status === "added" ? undefined : file.filename),
    };
  } catch {
    return null;
  }
}

interface PrDiffOptions {
  mode: DiffViewMode;
  wordWrap: boolean;
}

function FileDiff({
  file,
  repository,
  pr,
  busy,
  save,
  mode,
  wordWrap,
}: SectionProps & PrDiffOptions & { file: PrFile }) {
  const t = useTranslations();
  const fileDiff = useMemo(() => parsePullRequestDiff(file), [file]);
  const [selection, setSelection] = useState<{
    line: number;
    side: "LEFT" | "RIGHT";
  } | null>(null);
  const selectLine = useCallback((range: SelectedLineRange) => {
    setSelection({
      line: range.start,
      side: range.side === "deletions" ? "LEFT" : "RIGHT",
    });
  }, []);
  return (
    <div className="space-y-3">
      {file.previous_filename ? (
        <div className="border-b border-surface-200 dark:border-surface-800 px-4 py-2 text-xs text-muted-foreground">
          {file.previous_filename} → {file.filename}
        </div>
      ) : null}
      {fileDiff ? (
        <div className={wordWrap ? "overflow-x-hidden" : "overflow-x-auto"}>
          <IdeDiffViewer
            className={wordWrap ? "min-w-0" : "min-w-[720px]"}
            diffStyle={mode}
            wordWrap={wordWrap}
            fileDiff={fileDiff}
            changedLineCount={file.additions + file.deletions}
            onLineComment={
              pr.state === "open" && !busy ? selectLine : undefined
            }
            selectedLines={
              selection
                ? {
                    start: selection.line,
                    end: selection.line,
                    side: selection.side === "LEFT" ? "deletions" : "additions",
                  }
                : null
            }
          />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {file.patch
            ? t("pullRequests.patchUnavailable")
            : t("pullRequests.noPatch")}
        </p>
      )}
      {selection ? (
        <div className="rounded-md border p-3">
          <p className="mb-2 text-xs text-muted-foreground">
            {t(
              selection.side === "LEFT"
                ? "pullRequests.oldLine"
                : "pullRequests.newLine",
              { line: selection.line },
            )}{" "}
            · {pr.commit.slice(0, 8)}
          </p>
          <Composer
            key={`${pr.commit}:${file.filename}:${selection.side}:${selection.line}`}
            storageKey={draftKey(
              repository,
              pr.number,
              `${pr.commit}:${file.filename}:${selection.side}:${selection.line}`,
            )}
            label={t("pullRequests.postInlineComment")}
            busy={busy}
            onCancel={() => setSelection(null)}
            onSubmit={async (body) => {
              const ok = await save({
                action: "inline",
                body,
                path: file.filename,
                ...selection,
                commit: pr.commit,
              });
              if (ok) setSelection(null);
              return ok;
            }}
          />
        </div>
      ) : null}
    </div>
  );
}

function PullRequestFileRow({
  file,
  threads,
  expanded,
  onExpandedChange,
  ...props
}: SectionProps &
  PrDiffOptions & {
    file: PrFile;
    threads: PrComment[];
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
  }) {
  const t = useTranslations();
  const { repository, pr, busy, save } = props;
  const [reply, setReply] = useState<number | null>(null);
  const roots = threads.filter(
    (comment) => comment.path === file.filename && !comment.in_reply_to_id,
  );
  const change: ProjectGitStatusEntry = {
    path: file.filename,
    previousPath: file.previous_filename ?? null,
    addedLines: file.additions,
    removedLines: file.deletions,
    status:
      file.status === "added"
        ? "untracked"
        : file.status === "removed"
          ? "deleted"
          : file.status === "renamed"
            ? "renamed"
            : file.status === "copied"
              ? "copied"
              : "modified",
    staged: false,
    unstaged: false,
  };
  return (
    <Collapsible
      open={expanded}
      onOpenChange={onExpandedChange}
      className="border-b border-surface-200 dark:border-surface-700 bg-background"
    >
      <FileChangeHeader
        change={change}
        expanded={expanded}
        onToggle={() => onExpandedChange(!expanded)}
      />
      <CollapsibleContent className="bg-surface-50 dark:bg-surface-900">
        <FileDiff file={file} {...props} />
        {roots.length > 0 ? (
          <div className="space-y-3 p-4">
            <h3 className="font-medium text-sm">
              {t("pullRequests.reviewThreads")}
            </h3>
            {roots.map((root) => (
              <Comment
                key={root.id}
                comment={root}
                {...{ repository, pr, busy, save }}
                inline
              >
                {threads
                  .filter((c) => c.in_reply_to_id === root.id)
                  .map((comment) => (
                    <Comment
                      key={comment.id}
                      comment={comment}
                      {...{ repository, pr, busy, save }}
                      inline
                    />
                  ))}
                {reply === root.id ? (
                  <Composer
                    key={`reply-${root.id}`}
                    storageKey={draftKey(
                      repository,
                      pr.number,
                      `reply-${root.id}`,
                    )}
                    label={t("pullRequests.reply")}
                    busy={busy}
                    onCancel={() => setReply(null)}
                    onSubmit={async (body) => {
                      const ok = await save({
                        action: "reply",
                        commentId: root.id,
                        body,
                      });
                      if (ok) setReply(null);
                      return ok;
                    }}
                  />
                ) : (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setReply(root.id)}
                  >
                    {t("pullRequests.reply")}
                  </Button>
                )}
              </Comment>
            ))}
          </div>
        ) : null}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function Files(props: SectionProps) {
  const t = useTranslations();
  const panelsT = useTranslations("panels");
  const [mode, setMode] = useState<DiffViewMode>("unified");
  const [wordWrap, setWordWrap] = useState(true);
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(
    () => new Set(),
  );
  const { scope, repository, pr, active } = props;
  const files = usePrPage<PrFile>(
    scope,
    repository,
    pr.number,
    "files",
    active,
    pr.commit,
  );
  const threads = usePrPage<PrComment>(
    scope,
    repository,
    pr.number,
    "threads",
    active,
  );
  const allExpanded =
    files.items.length > 0 &&
    files.items.every((file) => expandedPaths.has(file.filename));
  const expandTitle = allExpanded
    ? panelsT("collapseAll")
    : panelsT("expandAll");
  const setFileExpanded = (path: string, expanded: boolean) =>
    setExpandedPaths((previous) => {
      const next = new Set(previous);
      if (expanded) next.add(path);
      else next.delete(path);
      return next;
    });
  return (
    <div>
      <div className="flex items-center gap-3 border-b border-surface-200 dark:border-surface-800 bg-surface-50 dark:bg-surface-900 px-3 py-2">
        <span className="min-w-0 flex-1 text-sm font-medium">
          {t("common.files")}
        </span>
        <DiffViewModeToggle mode={mode} onChange={setMode} />
        <Button
          aria-label={expandTitle}
          title={expandTitle}
          className="size-7 p-0"
          disabled={!files.items.length}
          variant="outline"
          onClick={() =>
            setExpandedPaths(
              allExpanded
                ? new Set()
                : new Set(files.items.map((file) => file.filename)),
            )
          }
        >
          {allExpanded ? (
            <ChevronsDownUp className="size-3.5" />
          ) : (
            <ChevronsUpDown className="size-3.5" />
          )}
        </Button>
        <WordWrapToggle onPressedChange={setWordWrap} pressed={wordWrap} />
      </div>
      {files.items.map((file) => (
        <PullRequestFileRow
          key={`${file.filename}:${pr.commit}`}
          file={file}
          threads={threads.items}
          mode={mode}
          wordWrap={wordWrap}
          expanded={expandedPaths.has(file.filename)}
          onExpandedChange={(expanded) =>
            setFileExpanded(file.filename, expanded)
          }
          {...props}
        />
      ))}
      {files.loading || files.error || files.hasMore ? (
        <div className="p-4">
          <PageFooter data={files} />
        </div>
      ) : null}
      {threads.error || threads.hasMore ? (
        <div className="p-4">
          <PageFooter data={threads} />
        </div>
      ) : null}
    </div>
  );
}
