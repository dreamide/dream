import { ImageOff, Images, Plus } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import type { ProjectConfig } from "@/types/ide";
import { ChatStatusIndicator } from "../chat-status-indicator";
import { EmptyNamedWorkspace } from "../empty-named-workspace";
import { useProjectActivity } from "../header/use-project-activity";
import { useIdeStore } from "../ide-store";
import { showNamedProject } from "../named-projects";
import { isCollectionProject } from "../project-kind";
import { projectResourceKey, useProjectResource } from "../project-resources";
import { CollectionDialog } from "./collection-dialog";

const visibility = new WeakMap<Element, (near: boolean) => void>();
let observer: IntersectionObserver | undefined;

function CollectionCover({ path }: Pick<ProjectConfig, "path">) {
  const t = useTranslations("imagine");
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const card = ref.current;
    if (!card) return;
    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          visibility.get(entry.target)?.(entry.isIntersecting);
      },
      { rootMargin: "160px" },
    );
    const shared = observer;
    visibility.set(card, setNear);
    shared.observe(card);
    return () => {
      visibility.delete(card);
      shared.unobserve(card);
    };
  }, []);
  const { data, error } = useProjectResource(
    near ? projectResourceKey("collectionCover", path, {}) : null,
  );
  return (
    <span
      ref={ref}
      className="flex aspect-[3/2] w-full items-center justify-center overflow-hidden rounded-lg bg-surface-200 text-muted-foreground dark:bg-surface-800"
    >
      {data ? (
        <img alt="" className="size-full object-cover" src={data} />
      ) : error ? (
        <ImageOff aria-label={t("imageUnavailable")} className="size-6" />
      ) : data === null ? (
        <Images className="size-6 opacity-50" />
      ) : (
        <span className="size-full bg-muted motion-safe:animate-pulse" />
      )}
    </span>
  );
}

export function CollectionLibrary() {
  const t = useTranslations("imagine");
  const panels = useTranslations("panels");
  const format = useFormatter();
  const projects = useIdeStore((s) => s.projects);
  const closed = useIdeStore((s) => s.closedProjects);
  const activity = useProjectActivity();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const collections = useMemo(
    () =>
      [...projects, ...closed]
        .filter(isCollectionProject)
        .map((project) => ({
          project,
          used:
            Date.parse(project.lastUsedAt ?? project.standalone.createdAt) || 0,
        }))
        .sort(
          (a, b) =>
            b.used - a.used || a.project.name.localeCompare(b.project.name),
        ),
    [projects, closed],
  );
  if (!collections.length) return <EmptyNamedWorkspace view="imagine" />;

  const search = query.trim().toLocaleLowerCase();
  const matches = collections.filter(({ project }) =>
    project.name.toLocaleLowerCase().includes(search),
  );
  return (
    <div className="mx-auto flex h-full max-w-6xl flex-col px-6 pt-5">
      <div className="flex flex-wrap items-center gap-3 px-2 pb-5">
        <h1 className="me-auto text-xl font-semibold">{t("collections")}</h1>
        <SearchInput
          autoFocus
          className="w-64 max-w-full"
          clearLabel={panels("clearSearch")}
          onValueChange={setQuery}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.nativeEvent.isComposing &&
              matches[0]
            )
              showNamedProject(matches[0].project.id);
          }}
          placeholder={t("searchCollections")}
          value={query}
        />
        <Button onClick={() => setCreating(true)} size="sm">
          <Plus className="size-4" />
          {t("newCollection")}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1">
        {!matches.length ? (
          <p
            role="status"
            className="py-10 text-center text-sm text-muted-foreground"
          >
            {t("noCollections")}
          </p>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-x-3 gap-y-5 p-1 pb-12">
            {matches.map(({ project, used }) => (
              <Button
                key={project.id}
                variant="ghost"
                className="h-auto min-w-0 flex-col items-start justify-start gap-1 rounded-xl p-1 text-start text-foreground hover:bg-surface-200 dark:hover:bg-surface-800"
                title={project.name}
                onClick={() => showNamedProject(project.id)}
              >
                <CollectionCover path={project.path} />
                <span className="mt-1 flex w-full items-center gap-2 px-1">
                  <span className="truncate text-sm text-foreground">
                    {project.name}
                  </span>
                  <ChatStatusIndicator
                    awaiting={activity.awaitingAnswer.has(project.id)}
                    completed={activity.completed.has(project.id)}
                    running={activity.running.has(project.id)}
                    titleGenerating={false}
                  />
                </span>
                {used > 0 && (
                  <span className="px-1 text-xs font-normal text-muted-foreground">
                    {format.dateTime(used, { dateStyle: "medium" })}
                  </span>
                )}
              </Button>
            ))}
          </div>
        )}
      </div>
      {creating && (
        <CollectionDialog onClose={() => setCreating(false)} remove={false} />
      )}
    </div>
  );
}
