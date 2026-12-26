import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  CircleX,
  Clock3,
  ExternalLink,
  File,
  GitBranch,
  GitMerge,
  type LucideIcon,
  Pencil,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { Messages } from "@/i18n/messages";
import { type ProjectScope, projectScope } from "@/lib/project-resource-cache";
import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { GitPanelHeaderActions } from "../git-panel/header-actions";
import { AppShellPlaceholder } from "../ide-helpers";
import { useIdeStore } from "../ide-store";
import {
  type PullRequestChecks,
  type PullRequestDetail,
  type PullRequestSummary,
  usePullRequestContext,
  usePullRequestRead,
  writePullRequest,
} from "./api";
import {
  EditDescription,
  EditTitle,
  Markdown,
  PullRequestLoading,
  type Save,
  SummaryComments,
} from "./discussion";
import { Files } from "./files";
import { MergePrDialog } from "./merge-pr-dialog";
import { PullRequestStatus } from "./status-badge";

const message = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;
/** How a checks outcome looks: its label, colour and icon. */
function checkPresentation(
  outcome: PullRequestChecks["outcome"],
  state: PullRequestSummary["state"] = "open",
  failedCount = 0,
): {
  labelKey: keyof Messages["pullRequests"];
  count?: number;
  className: string;
  icon: LucideIcon;
} {
  switch (outcome) {
    case "unavailable":
      return {
        className: "text-muted-foreground",
        icon: Clock3,
        labelKey: "checksUnavailable",
      };
    case "none":
      return {
        className: "text-muted-foreground",
        icon: CheckCircle2,
        labelKey: "noChecks",
      };
    case "failed":
      return {
        className:
          state === "open" ? "text-destructive" : "text-muted-foreground",
        count: failedCount,
        icon: CircleX,
        labelKey: "checksAttention",
      };
    case "pending":
      return {
        className: "text-amber-700 dark:text-amber-300",
        icon: Clock3,
        labelKey: "checksPending",
      };
    case "passed":
      return {
        className: "text-success-foreground",
        icon: CheckCircle2,
        labelKey: "checksPassed",
      };
  }
}

function usePullRequestDetail({
  active,
  scope,
  repository,
  number,
}: {
  active: boolean;
  scope: ProjectScope;
  repository: string;
  number: number;
}) {
  const t = useTranslations();
  const resource = usePullRequestRead<PullRequestDetail>(
    scope,
    { action: "detail", repository, number },
    active,
  );
  const pr = resource.data ?? null;
  const [writeError, setError] = useState<string | null>(null);
  const error =
    writeError ??
    (resource.error === undefined
      ? null
      : message(resource.error, t("ui.requestFailed")));
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const loading = resource.loading || resource.version === null;
  const save: Save = async (input) => {
    if (writing.current) return false;
    writing.current = true;
    setBusy(true);
    setError(null);
    try {
      await writePullRequest(scope, {
        repository,
        number,
        ...input,
      });
      return true;
    } catch (error) {
      setError(message(error, t("ui.requestFailed")));
      return false;
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };
  return { pr, busy, error, save, loading };
}

function Detail({
  active,
  scope,
  repository,
  number,
}: {
  active: boolean;
  scope: ProjectScope;
  repository: string;
  number: number;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const { pr, busy, error, save, loading } = usePullRequestDetail({
    active,
    scope,
    repository,
    number,
  });
  const [tab, setTab] = useState("overview");
  const [editing, setEditing] = useState(false);
  const [descriptionOpen, setDescriptionOpen] = useState(true);
  const [checksOpen, setChecksOpen] = useState(true);
  const [checksNavigation, setChecksNavigation] = useState(0);
  const checksSection = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!checksNavigation || tab !== "overview") return;
    checksSection.current?.scrollIntoView({ block: "nearest" });
    checksSection.current?.focus({ preventScroll: true });
  }, [checksNavigation, tab]);
  const [editingTitle, setEditingTitle] = useState(false);
  const openExternalUrl = useIdeStore((s) => s.openExternalUrl);
  const section = pr
    ? {
        scope,
        repository,
        pr,
        active,
        busy,
        save,
      }
    : null;
  const checks = pr
    ? checkPresentation(pr.checks.outcome, pr.state, pr.checks.failedCount)
    : null;
  return (
    <Tabs
      value={tab}
      onValueChange={(value) => setTab(String(value))}
      className="h-full min-h-0 flex-col gap-0"
    >
      {pr ? (
        <>
          <div className="space-y-2 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => openExternalUrl(pr.url)}
                className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                title={t("pullRequests.openGitHub")}
              >
                <span className="truncate">
                  {repository.split("/").slice(1).join("/")}
                </span>
                <span className="text-primary">#{pr.number}</span>
                <ExternalLink className="size-3 shrink-0" />
              </button>
              <PullRequestStatus pr={pr} />
            </div>
            {editingTitle ? (
              <EditTitle
                key={`${repository}:${number}`}
                {...{ pr, repository, busy, save }}
                close={() => setEditingTitle(false)}
              />
            ) : (
              <div className="group/title flex items-start gap-2">
                <h2 className="min-w-0 flex-1 break-words text-sm font-semibold leading-relaxed">
                  {pr.title}
                </h2>
                {pr.canEdit ? (
                  <button
                    type="button"
                    aria-label={t("pullRequests.editTitle")}
                    title={t("pullRequests.editTitle")}
                    disabled={busy}
                    className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/title:opacity-100 focus-visible:opacity-100 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => setEditingTitle(true)}
                  >
                    <Pencil className="size-3.5" />
                  </button>
                ) : null}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Avatar className="size-5">
                <AvatarImage
                  src={
                    pr.authorAvatarUrl ||
                    (repository.startsWith("github.com/") && pr.author
                      ? `https://github.com/${encodeURIComponent(pr.author)}.png?size=40`
                      : undefined)
                  }
                  alt={pr.author}
                />
                <AvatarFallback className="text-[10px]">
                  {pr.author.slice(0, 1).toUpperCase()}
                </AvatarFallback>
              </Avatar>
              <span>{pr.author}</span>
              <span>·</span>
              <time
                dateTime={pr.updatedAt}
                title={format.dateTime(new Date(pr.updatedAt), {
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              >
                {t("pullRequests.updated", {
                  time: format.relativeTime(new Date(pr.updatedAt)),
                })}
              </time>

              <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-2">
                <div className="flex min-w-0 items-center gap-2">
                  <GitBranch className="size-3 shrink-0" />
                  <span className="truncate" title={pr.head}>
                    {pr.head}
                  </span>
                  <ArrowRight className="size-3 shrink-0" />
                  <span className="truncate" title={pr.base}>
                    {pr.base}
                  </span>
                </div>
                <span className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
                  <File className="size-3" />
                  {t("ui.fileCount", { count: pr.changedFiles })}
                  <span className="text-emerald-600">+{pr.additions}</span>
                  <span className="text-rose-600">−{pr.deletions}</span>
                </span>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-surface-200 dark:border-surface-800 px-3 py-2">
            <TabsList aria-label={t("pullRequests.views")}>
              <TabsTrigger value="overview">
                {t("pullRequests.summary")}
              </TabsTrigger>
              <TabsTrigger value="files">
                {t("workspace.workspaceCode")}
              </TabsTrigger>
            </TabsList>
            {checks ? (
              <Button
                variant="ghost"
                size="xs"
                title={
                  pr.state === "merged" && checks.count
                    ? t("pullRequests.mergedChecksFailed")
                    : t("pullRequests.checks")
                }
                onClick={() => {
                  setTab("overview");
                  setChecksOpen(true);
                  setChecksNavigation((value) => value + 1);
                }}
                className={cn(
                  "ml-auto flex items-center gap-1.5 text-xs",
                  checks.className,
                )}
              >
                <checks.icon className="size-3.5" />
                {t(`pullRequests.${checks.labelKey}`, {
                  count: checks.count ?? 0,
                })}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}
      <div
        className={cn(
          "min-h-0 flex-1 overflow-auto",
          tab !== "files" && "p-4 space-y-5",
        )}
      >
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-destructive p-3 text-sm text-destructive whitespace-pre-wrap"
          >
            {error}
          </p>
        ) : null}
        {loading && !pr ? <PullRequestLoading fill /> : null}
        {pr && section ? (
          tab === "overview" ? (
            <TabsContent value="overview" className="space-y-5">
              <Collapsible
                className="group/description"
                open={descriptionOpen}
                onOpenChange={setDescriptionOpen}
              >
                <div className="flex items-center justify-between gap-2">
                  <CollapsibleTrigger className="group flex items-center gap-1.5 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                    {t("common.description")}
                    <ChevronDown className="size-3 transition-transform group-aria-expanded:rotate-180" />
                  </CollapsibleTrigger>
                  {pr.canEdit && !editing ? (
                    <button
                      type="button"
                      aria-label={t("pullRequests.editDescription")}
                      title={t("pullRequests.editDescription")}
                      className="flex size-7 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-hover/description:opacity-100 focus-visible:opacity-100 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => {
                        setDescriptionOpen(true);
                        setEditing(true);
                      }}
                    >
                      <Pencil className="size-3.5" />
                    </button>
                  ) : null}
                </div>
                <CollapsibleContent keepMounted className="pt-3">
                  {editing ? (
                    <EditDescription
                      key={`${repository}:${number}`}
                      {...{ pr, repository, busy, save }}
                      close={() => setEditing(false)}
                    />
                  ) : (
                    <Markdown>{pr.body}</Markdown>
                  )}
                </CollapsibleContent>
              </Collapsible>
              <Collapsible
                ref={checksSection}
                tabIndex={-1}
                open={checksOpen}
                onOpenChange={setChecksOpen}
              >
                <CollapsibleTrigger className="group flex items-center gap-1.5 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {t("pullRequests.checks")}
                  <ChevronDown className="size-3 transition-transform group-aria-expanded:rotate-180" />
                </CollapsibleTrigger>
                <CollapsibleContent className="space-y-3 pt-3">
                  {pr.checks.outcome === "unavailable" ? (
                    <p className="text-xs text-muted-foreground">
                      {t("pullRequests.checksUnavailable")}
                    </p>
                  ) : !pr.checks.items.length ? (
                    <p className="text-xs text-muted-foreground">
                      {t("pullRequests.noChecks")}
                    </p>
                  ) : (
                    pr.checks.items.map((check) => {
                      const status = checkPresentation(
                        check.outcome,
                        pr.state,
                        check.outcome === "failed" ? 1 : 0,
                      );
                      const { url } = check;
                      return (
                        <div
                          key={check.key}
                          className="flex items-center justify-between gap-3 text-xs"
                        >
                          <span className="flex items-center gap-2">
                            <status.icon
                              className={cn("size-3.5", status.className)}
                            />
                            {url ? (
                              <Button
                                variant="link"
                                size="xs"
                                className="h-auto whitespace-normal p-0 text-inherit"
                                onClick={() => openExternalUrl(url)}
                              >
                                {check.name}
                                <ExternalLink className="size-3 shrink-0" />
                              </Button>
                            ) : (
                              check.name
                            )}
                          </span>
                          <span className="sr-only">
                            {t(`pullRequests.${status.labelKey}`, {
                              count: status.count ?? 0,
                            })}
                          </span>
                        </div>
                      );
                    })
                  )}
                </CollapsibleContent>
              </Collapsible>
              <SummaryComments key={number} {...section} />
            </TabsContent>
          ) : (
            <TabsContent value="files" className="h-full">
              <Files key={`${number}:${pr.commit}`} {...section} />
            </TabsContent>
          )
        ) : null}
      </div>
    </Tabs>
  );
}

/** The pull request for the project's current branch: the Git panel's tab. */
export function PullRequestView({
  project,
  active = true,
}: {
  project: ProjectConfig;
  active?: boolean;
}) {
  const t = useTranslations();
  const scope = projectScope(project);
  const context = usePullRequestContext(project.path, active, scope.hostId);
  const [mergeTarget, setMergeTarget] = useState<{
    repository: string;
    number: number;
  } | null>(null);
  const repository = context.data?.repository;
  const current = context.data?.current;
  const refresh = () => {
    context.refresh();
  };
  const panelsT = useTranslations("panels");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <GitPanelHeaderActions active={active}>
        {current?.state === "open" ? (
          <Button
            size="sm"
            disabled={current.draft || !repository}
            onClick={() => {
              if (repository)
                setMergeTarget({ repository, number: current.number });
            }}
            title={
              current.draft
                ? t("pullRequests.markReady")
                : t("pullRequests.mergePr")
            }
          >
            <GitMerge className="size-3.5" />
            {t("worktrees.merge")}
          </Button>
        ) : null}
      </GitPanelHeaderActions>
      {context.error ? (
        <div role="alert" className="p-4 text-sm space-y-3">
          <p className="text-destructive whitespace-pre-wrap">
            {context.error}
          </p>
          <Button size="sm" variant="outline" onClick={refresh}>
            {t("pullRequests.retry")}
          </Button>
        </div>
      ) : !repository ? (
        <PullRequestLoading fill />
      ) : current ? (
        <div className="flex-1 min-h-0">
          <Detail
            key={`${scope.hostId}:${project.path}:${repository}:${context.data?.branch}:${current.number}`}
            active={active}
            scope={scope}
            repository={repository}
            number={current.number}
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0">
          <AppShellPlaceholder message={panelsT("noPullRequestForBranch")} />
        </div>
      )}
      {mergeTarget ? (
        <MergePrDialog
          key={`${scope.hostId}:${project.path}:${mergeTarget.repository}:${mergeTarget.number}`}
          scope={scope}
          repository={mergeTarget.repository}
          number={mergeTarget.number}
          onClose={() => setMergeTarget(null)}
        />
      ) : null}
    </div>
  );
}
