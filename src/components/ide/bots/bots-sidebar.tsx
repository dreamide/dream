import { Ellipsis, FilePenLine, FolderOpen, Plus, Trash2 } from "lucide-react";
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
import { isBotProject } from "../project-kind";
import { ProjectSidebar } from "../projects-panel";
import { SIDEBAR_COLUMN_CLASS_NAME } from "../workspace/constants";
import {
  WorkspaceNavButton,
  WorkspaceNewChatButton,
} from "../workspace/nav-button";
import { WorkspaceActions } from "../workspace/workspace-actions";
import { BotDialog } from "./bot-dialog";
import { BotIcon } from "./bot-icon";

export function BotsSidebar({ project }: { project: ProjectConfig }) {
  const t = useTranslations("bots");
  const common = useTranslations("common");
  const imagine = useTranslations("imagine");
  const openLocalPath = useOpenLocalPath();
  const projects = useIdeStore((s) => s.projects);
  const closed = useIdeStore((s) => s.closedProjects);
  const addChat = useIdeStore((s) => s.addChat);
  const activity = useProjectActivity();
  const [action, setAction] = useState<{
    type: "create" | "edit" | "delete";
    id: string;
  } | null>(null);
  if (action && action.id !== project.id) setAction(null);
  const dialog = action?.id === project.id ? action.type : null;
  const setDialog = (type: "create" | "edit" | "delete" | null) =>
    setAction(type ? { type, id: project.id } : null);
  const list = [...projects, ...closed]
    .filter(isBotProject)
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <aside className={SIDEBAR_COLUMN_CLASS_NAME}>
      <div className="flex shrink-0 items-center gap-1 p-2">
        <WorkspaceNewChatButton onClick={() => addChat(project.id)} />
        <WorkspaceNavButton
          title={t("create")}
          onClick={() => setDialog("create")}
        >
          <Plus className="size-4" />
        </WorkspaceNavButton>
      </div>
      <ScrollArea className="min-h-0 flex-1">
        <div className="space-y-1 px-2">
          {list.map((bot) => {
            const selected = project.id === bot.id;
            return (
              <section key={bot.id}>
                <div
                  className={cn(
                    "flex items-center rounded-md",
                    selected
                      ? "bg-surface-200 dark:bg-surface-800"
                      : "hover:bg-surface-200/60 dark:hover:bg-surface-800/60",
                  )}
                >
                  <Button
                    className="min-w-0 flex-1 justify-start gap-2 px-[7px] hover:bg-transparent dark:hover:bg-transparent"
                    size="sm"
                    aria-current={selected ? "page" : undefined}
                    variant="ghost"
                    onClick={(event) => {
                      if (event.detail < 2) showNamedProject(bot.id);
                    }}
                    onDoubleClick={() =>
                      setAction({ type: "edit", id: bot.id })
                    }
                  >
                    <BotIcon bot={bot} />
                    <span className="truncate">{bot.name}</span>
                    <ChatStatusIndicator
                      awaiting={activity.awaitingAnswer.has(bot.id)}
                      running={activity.running.has(bot.id)}
                      completed={activity.completed.has(bot.id)}
                      titleGenerating={false}
                    />
                  </Button>
                  {selected && (
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        render={
                          <Button
                            className="me-1 size-7 p-0 text-muted-foreground hover:bg-transparent hover:text-foreground aria-expanded:bg-transparent dark:hover:bg-transparent"
                            size="icon-sm"
                            variant="ghost"
                            aria-label={bot.name}
                          />
                        }
                      >
                        <Ellipsis />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-max">
                        <DropdownMenuItem onClick={() => setDialog("edit")}>
                          <FilePenLine />
                          {common("edit")}
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          onClick={() => openLocalPath(bot.path, bot.id)}
                        >
                          <FolderOpen />
                          {imagine("showFolder")}
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => setDialog("delete")}>
                          <Trash2 />
                          {common("delete")}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
                {selected && <ProjectSidebar project={project} inline />}
              </section>
            );
          })}
        </div>
      </ScrollArea>
      <WorkspaceActions className="m-2 self-start" />
      {dialog && (
        <BotDialog
          project={dialog === "create" ? undefined : project}
          remove={dialog === "delete"}
          onClose={() => setDialog(null)}
        />
      )}
    </aside>
  );
}
