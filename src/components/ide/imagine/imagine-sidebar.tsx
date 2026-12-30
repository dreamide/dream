import {
  Ellipsis,
  FilePenLine,
  FolderOpen,
  Images,
  Plus,
  SquarePen,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { ChatStatusIndicator } from "../chat-status-indicator";
import { useOpenLocalPath } from "../connection/use-open-local-path";
import { useProjectActivity } from "../header/use-project-activity";
import { useIdeStore } from "../ide-store";
import { showNamedProject } from "../named-projects";
import { isCollectionProject } from "../project-kind";
import { ProjectSidebar } from "../projects-panel";
import {
  NEW_CHAT_BUTTON_CLASS_NAME,
  SIDEBAR_COLUMN_CLASS_NAME,
} from "../workspace/constants";
import { WorkspaceActions } from "../workspace/workspace-actions";
import { CollectionDialog } from "./collection-dialog";

export const ImagineSidebar = ({ project }: { project: ProjectConfig }) => {
  const t = useTranslations("imagine");
  const common = useTranslations("common");
  const workspaceT = useTranslations("workspace");
  const openLocalPath = useOpenLocalPath();
  const projects = useIdeStore((s) => s.projects);
  const closed = useIdeStore((s) => s.closedProjects);
  const activity = useProjectActivity();
  const addChat = useIdeStore((s) => s.addChat);
  const [action, setAction] = useState<{
    type: "create" | "rename" | "delete";
    id: string;
  } | null>(null);
  // A dialog belongs to the collection it was opened on.
  if (action && action.id !== project.id) setAction(null);
  const dialog = action?.id === project.id ? action.type : null;
  const collections = [...projects, ...closed]
    .filter(isCollectionProject)
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <aside className={SIDEBAR_COLUMN_CLASS_NAME}>
      <div className="flex shrink-0 items-start gap-1 p-2">
        <Button
          className={cn(
            NEW_CHAT_BUTTON_CLASS_NAME,
            "min-w-0 flex-1 justify-start gap-2 px-[7px]",
          )}
          onClick={() => addChat(project.id)}
          variant="ghost"
        >
          <SquarePen />
          {workspaceT("newChat")}
        </Button>
        <Button
          aria-label={t("newCollection")}
          onClick={() => setAction({ id: project.id, type: "create" })}
          size="icon-sm"
          title={t("newCollection")}
          variant="ghost"
        >
          <Plus />
        </Button>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-1 px-2">
          {collections.map((collection) => {
            const selected = project.id === collection.id;
            return (
              <section key={collection.id}>
                <div
                  className={cn(
                    "flex items-center rounded-md",
                    selected
                      ? "bg-surface-200 dark:bg-surface-800"
                      : "hover:bg-surface-200/60 dark:hover:bg-surface-800/60",
                  )}
                >
                  <Button
                    aria-current={selected ? "page" : undefined}
                    className="min-w-0 flex-1 justify-start gap-2 px-[7px] hover:bg-transparent dark:hover:bg-transparent"
                    size="sm"
                    onClick={(event) => {
                      if (event.detail < 2) showNamedProject(collection.id);
                    }}
                    onDoubleClick={() =>
                      setAction({
                        id: collection.id,
                        type: "rename",
                      })
                    }
                    variant="ghost"
                  >
                    <Images className="size-4 shrink-0" />
                    <span className="truncate">{collection.name}</span>
                    <ChatStatusIndicator
                      awaiting={activity.awaitingAnswer.has(collection.id)}
                      completed={activity.completed.has(collection.id)}
                      running={activity.running.has(collection.id)}
                      titleGenerating={false}
                    />
                  </Button>
                  {selected ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            aria-label={`${common("more")}: ${collection.name}`}
                            className="me-1 size-7 p-0 text-muted-foreground hover:bg-transparent hover:text-foreground aria-expanded:bg-transparent dark:hover:bg-transparent"
                            size="icon-sm"
                            variant="ghost"
                          />
                        }
                      >
                        <Ellipsis />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-max">
                        <DropdownMenuItem
                          onClick={() =>
                            setAction({
                              id: collection.id,
                              type: "rename",
                            })
                          }
                        >
                          <FilePenLine />
                          {common("rename")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() =>
                            openLocalPath(collection.path, collection.id)
                          }
                        >
                          <FolderOpen />
                          {t("showFolder")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() =>
                            setAction({
                              id: collection.id,
                              type: "delete",
                            })
                          }
                        >
                          <Trash2 />
                          {common("delete")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : null}
                </div>
                {selected ? <ProjectSidebar inline project={project} /> : null}
              </section>
            );
          })}
        </div>
      </ScrollArea>
      <WorkspaceActions className="m-2 self-start" />
      {dialog ? (
        <CollectionDialog
          onClose={() => setAction(null)}
          project={dialog === "create" ? undefined : project}
          remove={dialog === "delete"}
        />
      ) : null}
    </aside>
  );
};
