import { FolderOpen, LayoutGrid, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ChatStatusIndicator } from "../chat-status-indicator";
import { useOpenLocalPath } from "../connection/use-open-local-path";
import { ProjectActionsMenu } from "../header/project-actions-menu";
import { useProjectActivity } from "../header/use-project-activity";
import { useIdeStore } from "../ide-store";
import { isCollectionProject } from "../project-kind";
import { StandardTabs } from "../standard-tabs";
import { WorkspaceNavButton } from "../workspace/nav-button";
import { CollectionDialog } from "./collection-dialog";

export function CollectionTabs() {
  const t = useTranslations("imagine");
  const projects = useIdeStore((s) => s.projects);
  const activeId = useIdeStore((s) => s.activeProjectId);
  const activate = useIdeStore((s) => s.setActiveProjectId);
  const openLocalPath = useOpenLocalPath();
  const reorder = useIdeStore((s) => s.reorderProjects);
  const activity = useProjectActivity();
  const [dialog, setDialog] = useState<
    "create" | { id: string; remove: boolean } | null
  >(null);
  const collections = projects.filter(isCollectionProject);
  const editing =
    dialog && dialog !== "create"
      ? collections.find((project) => project.id === dialog.id)
      : undefined;
  if (dialog && dialog !== "create" && !editing) setDialog(null);
  const edit = ({ id }: { id: string }) => setDialog({ id, remove: false });

  return (
    <>
      {collections.length > 0 && (
        <StandardTabs
          activeId={activeId}
          ariaLabel={t("collections")}
          interactiveClassName="[-webkit-app-region:no-drag]"
          items={collections.map(({ id, name, path }) => ({
            id,
            path,
            label: name,
            leading: (
              <ChatStatusIndicator
                awaiting={activity.awaitingAnswer.has(id)}
                completed={id !== activeId && activity.completed.has(id)}
                running={activity.running.has(id)}
                titleGenerating={false}
              />
            ),
          }))}
          onActivate={activate}
          onDoubleClick={edit}
          renderActions={(item) => (
            <ProjectActionsMenu project={item} onEdit={() => edit(item)}>
              <DropdownMenuItem
                onClick={() => openLocalPath(item.path, item.id)}
              >
                <FolderOpen />
                {t("showFolder")}
              </DropdownMenuItem>
              <DropdownMenuItem
                variant="destructive"
                onClick={() => setDialog({ id: item.id, remove: true })}
              >
                <Trash2 />
                {t("deleteCollection")}
              </DropdownMenuItem>
            </ProjectActionsMenu>
          )}
          onReorder={(from, to) => reorder(from, to, "imagine")}
          reservedEndWidth={48}
          after={
            <>
              <WorkspaceNavButton
                title={t("newCollection")}
                onClick={() => setDialog("create")}
              >
                <Plus className="size-4" />
              </WorkspaceNavButton>
              <WorkspaceNavButton
                active={!activeId}
                title={t("openCollection")}
                onClick={() => activate(null)}
              >
                <LayoutGrid className="size-4" />
              </WorkspaceNavButton>
            </>
          }
        />
      )}
      {(dialog === "create" || editing) && (
        <CollectionDialog
          onClose={() => setDialog(null)}
          project={editing}
          remove={dialog !== "create" && !!dialog?.remove}
        />
      )}
    </>
  );
}
