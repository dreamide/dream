// A Bot's memory, on its profile's Memory tab (GLOSSARY.md, Bot memory):
// the index, memory/MEMORY.md, and the topic files the Bot keeps beside it,
// each read as Markdown and edited in place. The Bot writes them with its
// own file tools, so this reads them as the Project's files and follows
// their refreshes; a save is refused when the Bot changed the file since it
// was opened.
import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { type MouseEvent, useMemo, useState } from "react";
import { MessageResponse } from "@/components/ai-elements/message";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, apiClient, getApiErrorMessage } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { getProjectHostId } from "../../../../electron/shared/persisted-state-codec.js";
import { useIdeStore } from "../ide-store";
import { projectResourceKey, useProjectResource } from "../project-resources";

const MEMORY_DIRECTORY = "memory";
export const MEMORY_INDEX = "memory/MEMORY.md";
/** How much of the index a turn is given (electron/host/bot-context.js). */
export const MEMORY_INDEX_MAX_BYTES = 8 * 1024;
/** How many memory files are listed. */
const LISTED_FILES = 500;

/**
 * The memory files to list, the index first and then the topic files by
 * path. The index is listed even before the Bot's home has one.
 */
export const memoryFilesOf = (files: readonly string[]): string[] => [
  MEMORY_INDEX,
  ...files
    .filter(
      (file) =>
        file !== MEMORY_INDEX && file.startsWith(`${MEMORY_DIRECTORY}/`),
    )
    .sort((a, b) => a.localeCompare(b)),
];

/** A topic file's name to show: its path under memory/, without `.md`. */
export const memoryTopicName = (file: string) =>
  file.slice(MEMORY_DIRECTORY.length + 1).replace(/\.md$/i, "");

/**
 * The memory file a link in `from` points to, or null when it points
 * elsewhere (another site, or outside memory/).
 */
export const memoryLinkTarget = (from: string, href: string): string | null => {
  if (!href || href.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(href)) {
    return null;
  }
  let path: string;
  try {
    path = decodeURIComponent(href.split("#")[0] ?? "");
  } catch {
    return null;
  }
  if (!path) return null;
  const parts = path.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  const resolved = parts.join("/");
  return resolved.startsWith(`${MEMORY_DIRECTORY}/`) ? resolved : null;
};

/** A memory file being edited: its text as opened, and as changed. */
interface MemoryEdit {
  file: string;
  opened: string;
  draft: string;
}

export const BotMemoryTab = ({
  active,
  name,
  project,
}: {
  /** Whether it is on screen; it is read only then. */
  active: boolean;
  /** The Bot's name, for the words around its memory. */
  name: string;
  project: ProjectConfig;
}) => {
  const t = useTranslations("bots");
  const bumpFilesRefresh = useIdeStore(
    (state) => state.bumpProjectFilesRefreshKey,
  );
  const hostId = getProjectHostId(project);
  const [selected, setSelected] = useState(MEMORY_INDEX);
  const [edit, setEdit] = useState<MemoryEdit | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const list = useProjectResource(
    projectResourceKey("projectFiles", project.path, {
      hostId,
      params: { directory: MEMORY_DIRECTORY, maxResults: LISTED_FILES },
    }),
    { active },
  );
  const files = useMemo(
    () => memoryFilesOf(list.data?.files ?? []),
    [list.data],
  );
  // A topic file the Bot removed leaves the index on screen.
  const shown = files.includes(selected) ? selected : MEMORY_INDEX;
  const topics = files.slice(1);
  const editing = edit?.file === shown ? edit : null;

  const file = useProjectResource(
    projectResourceKey("projectFileText", project.path, {
      hostId,
      params: { filePath: shown },
    }),
    { active },
  );
  const content = file.data?.content ?? null;
  const indexBytes = useMemo(
    () =>
      shown === MEMORY_INDEX && content !== null
        ? new TextEncoder().encode(content).length
        : 0,
    [content, shown],
  );

  const select = (next: string) => {
    setSelected(next);
    setEdit(null);
    setSaveError(null);
  };

  // A link to another memory file opens it here; any other link is left
  // to the renderer.
  const followLink = (event: MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest("a");
    const target = memoryLinkTarget(shown, anchor?.getAttribute("href") ?? "");
    if (!target || !files.includes(target)) return;
    event.preventDefault();
    event.stopPropagation();
    select(target);
  };

  const save = async () => {
    if (!editing || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      await apiClient.writeProjectFile(
        {
          content: editing.draft,
          expectedContent: editing.opened,
          filePath: editing.file,
          projectPath: project.path,
        },
        { hostId },
      );
      setEdit(null);
      bumpFilesRefresh(project.id);
    } catch (error) {
      setSaveError(
        error instanceof ApiError && error.status === 409
          ? t("memoryChanged", { name })
          : getApiErrorMessage(error, t("unableToSaveMemory")),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted-foreground text-xs">
        {t("memoryDescription", { name })}
      </p>

      <nav aria-label={t("memory")} className="flex flex-col gap-0.5">
        <MemoryFileButton
          label={t("memoryIndex")}
          onSelect={() => select(MEMORY_INDEX)}
          selected={shown === MEMORY_INDEX}
        />
        {topics.length > 0 ? (
          <>
            <p className="px-2 pt-2 pb-1 font-medium text-muted-foreground text-xs">
              {t("memoryTopics")}
            </p>
            {topics.map((topic) => (
              <MemoryFileButton
                key={topic}
                label={memoryTopicName(topic)}
                onSelect={() => select(topic)}
                selected={shown === topic}
              />
            ))}
          </>
        ) : list.data ? (
          <p className="px-2 pt-2 text-muted-foreground text-xs">
            {t("memoryNoTopics", { name })}
          </p>
        ) : null}
      </nav>

      <div className="space-y-3 border-surface-200 border-t pt-3 dark:border-surface-800">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            {shown === MEMORY_INDEX && content !== null ? (
              indexBytes > MEMORY_INDEX_MAX_BYTES ? (
                <p className="flex items-start gap-2 text-amber-600 text-xs dark:text-amber-400">
                  <TriangleAlert
                    aria-hidden
                    className="mt-0.5 size-3.5 shrink-0"
                  />
                  <span>{t("memoryIndexTooLong", { name })}</span>
                </p>
              ) : (
                <p className="text-muted-foreground text-xs">
                  {t("memoryIndexHint", { name })}
                </p>
              )
            ) : null}
          </div>
          {content !== null && !editing ? (
            <Button
              className="shrink-0"
              onClick={() => {
                setEdit({ draft: content, file: shown, opened: content });
                setSaveError(null);
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              {t("memoryEdit")}
            </Button>
          ) : null}
        </div>
        {editing ? (
          <div className="space-y-3">
            <Textarea
              aria-label={
                shown === MEMORY_INDEX
                  ? t("memoryIndex")
                  : memoryTopicName(shown)
              }
              autoFocus
              className="min-h-64 font-mono text-xs"
              disabled={saving}
              onChange={(event) =>
                setEdit((current) =>
                  current ? { ...current, draft: event.target.value } : current,
                )
              }
              value={editing.draft}
            />
            {saveError ? (
              <p className="text-destructive text-sm" role="alert">
                {saveError}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                disabled={saving}
                onClick={() => {
                  setEdit(null);
                  setSaveError(null);
                }}
                type="button"
                variant="ghost"
              >
                {t("cancel")}
              </Button>
              <Button
                disabled={saving || editing.draft === editing.opened}
                onClick={() => void save()}
                type="button"
              >
                {saving ? <Spinner className="size-4" /> : null}
                {saving ? t("saving") : t("save")}
              </Button>
            </div>
          </div>
        ) : file.error && content === null ? (
          <p className="text-destructive text-sm" role="alert">
            {t("unableToLoadMemory")}
          </p>
        ) : content === null ? (
          <div className="flex justify-center py-6">
            <Spinner className="size-5" />
          </div>
        ) : content.trim() === "" ? (
          <p className="text-muted-foreground text-sm">
            {t("memoryFileEmpty")}
          </p>
        ) : (
          // Catches clicks on the links inside; Enter on a link clicks it.
          <div className="text-sm" onClickCapture={followLink}>
            <MessageResponse>{content}</MessageResponse>
          </div>
        )}
      </div>
    </div>
  );
};

const MemoryFileButton = ({
  label,
  onSelect,
  selected,
}: {
  label: string;
  onSelect: () => void;
  selected: boolean;
}) => (
  <button
    aria-current={selected ? "true" : undefined}
    className={cn(
      "flex min-w-0 items-center rounded-md px-2 py-1.5 text-left text-sm",
      selected
        ? "bg-muted text-foreground"
        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
    )}
    onClick={onSelect}
    type="button"
  >
    <span className="truncate">{label}</span>
  </button>
);
