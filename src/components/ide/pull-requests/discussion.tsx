import { ChevronDown } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { Streamdown, type StreamdownProps } from "streamdown";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  InlineEditor,
  InlineEditorFooter,
} from "@/components/ui/inline-editor";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import type { ProjectScope } from "@/lib/project-resource-cache";
import { cn } from "@/lib/utils";
import {
  type PrComment,
  type PrWrite,
  type PullRequestDetail,
  usePrDraft,
  usePrPage,
} from "./api";
import { PrMarkdownImage } from "./markdown-image";

export const draftKey = (repository: string, number: number, kind: string) =>
  `dream:code-pr:${repository}:${number}:${kind}`;

const prMarkdownComponents = {
  img: PrMarkdownImage,
} as NonNullable<StreamdownProps["components"]>;

export function Markdown({ children }: { children: string }) {
  return (
    <div className="min-w-0 break-words text-sm leading-relaxed">
      <Streamdown mode="static" components={prMarkdownComponents}>
        {children || "—"}
      </Streamdown>
    </div>
  );
}

export function Composer({
  storageKey,
  initial = "",
  initialVersion,
  label,
  showLabel = true,
  submitLabel = label,
  busy,
  onSubmit,
  onCancel,
  allowEmpty = false,
}: {
  storageKey: string;
  initial?: string;
  initialVersion?: string;
  label: string;
  showLabel?: boolean;
  submitLabel?: string;
  busy: boolean;
  allowEmpty?: boolean;
  onSubmit: (body: string, version?: string) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const t = useTranslations();
  const draft = usePrDraft(storageKey, initial, initialVersion);
  const [submitting, setSubmitting] = useState(false);
  return (
    <div className="space-y-2">
      {showLabel ? (
        <span className="text-xs text-muted-foreground">{label}</span>
      ) : null}
      <Tabs defaultValue="write">
        <TabsList aria-label={t("pullRequests.editorMode", { label })}>
          <TabsTrigger value="write">
            {t("assistant.toolGroup.write")}
          </TabsTrigger>
          <TabsTrigger value="preview">{t("aiElements.preview")}</TabsTrigger>
        </TabsList>
        <InlineEditor>
          <TabsContent value="write">
            <Textarea
              aria-label={label}
              value={draft.value}
              disabled={busy}
              onChange={(e) => draft.update(e.target.value)}
              placeholder={t("pullRequests.writeMarkdown")}
              className="min-h-24 p-3 text-sm leading-relaxed md:leading-relaxed"
            />
          </TabsContent>
          <TabsContent value="preview">
            <div className="min-h-24 p-3">
              <Markdown>{draft.value}</Markdown>
            </div>
          </TabsContent>
          <InlineEditorFooter>
            {onCancel ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  draft.clear();
                  onCancel();
                }}
              >
                {t("common.cancel")}
              </Button>
            ) : null}
            <Button
              size="sm"
              disabled={busy || (!allowEmpty && !draft.value.trim())}
              onClick={async () => {
                if (busy || submitting) return;
                setSubmitting(true);
                try {
                  if (await onSubmit(draft.value, draft.version)) draft.clear();
                } finally {
                  setSubmitting(false);
                }
              }}
            >
              {submitting ? t("pullRequests.saving") : submitLabel}
            </Button>
          </InlineEditorFooter>
        </InlineEditor>
      </Tabs>
    </div>
  );
}

export type Save = (
  input: Omit<PrWrite, "number" | "repository">,
) => Promise<boolean>;
export interface SectionProps {
  scope: ProjectScope;
  repository: string;
  pr: PullRequestDetail;
  active: boolean;
  busy: boolean;
  save: Save;
}

export function EditDescription({
  pr,
  repository,
  busy,
  save,
  close,
}: {
  pr: PullRequestDetail;
  repository: string;
  busy: boolean;
  save: Save;
  close: () => void;
}) {
  const t = useTranslations();
  return (
    <Composer
      storageKey={draftKey(repository, pr.number, "description")}
      initial={pr.body}
      initialVersion={pr.updatedAt}
      label={t("common.description")}
      showLabel={false}
      submitLabel={t("common.save")}
      allowEmpty
      busy={busy}
      onCancel={close}
      onSubmit={async (body, version) => {
        const ok = await save({
          action: "edit",
          body,
          updatedAt: version ?? pr.updatedAt,
        });
        if (ok) close();
        return ok;
      }}
    />
  );
}

export function EditTitle({
  pr,
  repository,
  busy,
  save,
  close,
}: {
  pr: PullRequestDetail;
  repository: string;
  busy: boolean;
  save: Save;
  close: () => void;
}) {
  const t = useTranslations();
  const title = usePrDraft(
    draftKey(repository, pr.number, "title"),
    pr.title,
    pr.updatedAt,
  );
  const [submitting, setSubmitting] = useState(false);
  const cancel = () => {
    title.clear();
    close();
  };
  return (
    <form
      onSubmit={async (event) => {
        event.preventDefault();
        if (busy || submitting || !title.value.trim()) return;
        setSubmitting(true);
        try {
          if (
            await save({
              action: "edit",
              title: title.value,
              updatedAt: title.version ?? pr.updatedAt,
            })
          ) {
            title.clear();
            close();
          }
        } finally {
          setSubmitting(false);
        }
      }}
    >
      <InlineEditor>
        <Input
          aria-label={t("pullRequests.prTitle")}
          value={title.value}
          disabled={busy}
          maxLength={256}
          onChange={(event) => title.update(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !busy) {
              event.preventDefault();
              cancel();
            }
          }}
        />
        <InlineEditorFooter>
          <Button
            size="sm"
            type="button"
            variant="ghost"
            disabled={busy}
            onClick={cancel}
          >
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            type="submit"
            disabled={busy || !title.value.trim()}
          >
            {submitting ? t("pullRequests.saving") : t("common.save")}
          </Button>
        </InlineEditorFooter>
      </InlineEditor>
    </form>
  );
}

export function Comment({
  comment,
  repository,
  pr,
  busy,
  save,
  inline = false,
  children,
}: {
  comment: PrComment;
  repository: string;
  pr: PullRequestDetail;
  busy: boolean;
  save: Save;
  inline?: boolean;
  children?: ReactNode;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const reviewLabel = (state: string) => {
    const keys = {
      APPROVED: "assistant.approved",
      CHANGES_REQUESTED: "pullRequests.changesRequested",
      COMMENTED: "pullRequests.commented",
      DISMISSED: "pullRequests.dismissed",
      PENDING: "assistant.toolState.input-streaming",
    } as const;
    return Object.hasOwn(keys, state)
      ? t(keys[state as keyof typeof keys])
      : state;
  };
  const [editing, setEditing] = useState(false);
  const date = comment.created_at ?? comment.submitted_at ?? comment.updated_at;
  const submitted = Boolean(date) && Number.isFinite(new Date(date).getTime());
  return (
    <article className="relative flex items-start gap-3">
      <Avatar className="mt-1">
        <AvatarImage src={comment.user.avatar_url} alt={comment.user.login} />
        <AvatarFallback>
          {comment.user.login.slice(0, 1).toUpperCase()}
        </AvatarFallback>
      </Avatar>
      <div className="relative min-w-0 flex-1 rounded-lg bg-surface-50 text-foreground dark:bg-surface-900">
        <div className="flex min-h-10 flex-wrap items-center gap-2 px-4 pt-3 text-xs text-muted-foreground">
          <strong className="font-medium text-foreground">
            {comment.user.login}
          </strong>
          {comment.state ? <span>{reviewLabel(comment.state)}</span> : null}
          <time
            dateTime={submitted ? date : undefined}
            title={
              submitted
                ? format.dateTime(new Date(date), {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })
                : undefined
            }
          >
            {submitted
              ? format.relativeTime(new Date(date))
              : t("pullRequests.notSubmitted")}
          </time>
          {!inline && !comment.state && comment.user.login === pr.viewer ? (
            <button
              type="button"
              disabled={busy}
              className="ml-auto hover:text-foreground"
              onClick={() => setEditing(!editing)}
            >
              {t("common.edit")}
            </button>
          ) : null}
        </div>
        <div className="space-y-3 px-4 py-3">
          {comment.path ? (
            <div className="break-all text-xs text-muted-foreground">
              {comment.path}:{comment.line ?? comment.original_line} ·{" "}
              {comment.side === "LEFT"
                ? t("pullRequests.old")
                : t("pullRequests.new")}
              {comment.line === null ? ` · ${t("pullRequests.outdated")}` : ""}
            </div>
          ) : null}
          {editing ? (
            <Composer
              key={`edit-${comment.id}`}
              storageKey={draftKey(
                repository,
                pr.number,
                `comment-${comment.id}`,
              )}
              initial={comment.body}
              initialVersion={comment.updated_at}
              label={t("pullRequests.comment")}
              showLabel={false}
              submitLabel={t("common.save")}
              busy={busy}
              onCancel={() => setEditing(false)}
              onSubmit={async (body, version) => {
                const ok = await save({
                  action: "editComment",
                  commentId: comment.id,
                  body,
                  updatedAt: version ?? comment.updated_at,
                });
                if (ok) setEditing(false);
                return ok;
              }}
            />
          ) : (
            <Markdown>{comment.body}</Markdown>
          )}
          {children}
        </div>
      </div>
    </article>
  );
}

export function PullRequestLoading({ fill = false }: { fill?: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center justify-center",
        fill ? "h-full min-h-0 flex-1" : "py-6",
      )}
    >
      <Spinner className="size-4 text-muted-foreground" />
    </div>
  );
}

export function PageFooter({
  data,
}: {
  data: {
    error: string | null;
    loading: boolean;
    hasMore: boolean;
    more: () => void;
  };
}) {
  const t = useTranslations();
  return (
    <>
      {data.error ? (
        <p role="alert" className="text-sm text-destructive">
          {data.error}
        </p>
      ) : null}
      {data.loading ? (
        <PullRequestLoading />
      ) : data.hasMore ? (
        <Button size="sm" variant="outline" onClick={data.more}>
          {t("pullRequests.loadMore")}
        </Button>
      ) : null}
    </>
  );
}

export function SummaryComments(props: SectionProps) {
  const t = useTranslations();
  const { scope, repository, pr, active, busy, save } = props;
  const comments = usePrPage<PrComment>(
    scope,
    repository,
    pr.number,
    "comments",
    active,
  );
  const reviews = usePrPage<PrComment>(
    scope,
    repository,
    pr.number,
    "reviews",
    active,
  );
  const activity = [...comments.items, ...reviews.items].sort((a, b) =>
    (a.created_at ?? a.submitted_at ?? "").localeCompare(
      b.created_at ?? b.submitted_at ?? "",
    ),
  );
  return (
    <Collapsible defaultOpen>
      <CollapsibleTrigger className="group flex items-center gap-1.5 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {t("pullRequests.comments")}
        <ChevronDown className="size-3 transition-transform group-aria-expanded:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent keepMounted className="space-y-4 pt-3">
        <div className="relative space-y-6 before:absolute before:inset-y-0 before:left-[60px] before:w-px before:bg-surface-300 dark:before:bg-surface-700 empty:hidden">
          {activity.map((comment) => (
            <Comment
              key={`${comment.state ? "review" : "comment"}-${comment.id}`}
              comment={comment}
              {...{ repository, pr, busy, save }}
            />
          ))}
        </div>
        <PageFooter data={comments} />
        <PageFooter data={reviews} />
        <Composer
          storageKey={draftKey(repository, pr.number, "new-comment")}
          label={t("pullRequests.postComment")}
          showLabel={false}
          busy={busy}
          onSubmit={(body) => save({ action: "comment", body })}
        />
      </CollapsibleContent>
    </Collapsible>
  );
}
