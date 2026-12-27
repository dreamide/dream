import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import { FolderTree, Plus, Server } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { apiClient } from "@/lib/api-client";
import {
  createAccentSparklesPalette,
  DEFAULT_SPARKLES_PALETTE,
  type SparklesPaletteName,
} from "@/lib/sparkles-palettes";
import { useUiStore } from "@/lib/ui-store";
import { cn } from "@/lib/utils";
import { changeProjectFolder, useIdeStore } from "../ide-store";
import {
  isOrdinaryProject,
  isProjectOnHost,
  shellViewOf,
} from "../project-kind";
import { type StandardTabItem, StandardTabs } from "../standard-tabs";
import { useProjectEditorDestinations } from "../use-open-project-folder";
import { ProjectActionsMenu } from "./project-actions-menu";
import {
  type FolderEdit,
  type ProjectEditChanges,
  ProjectEditDialog,
  type ProjectEditTarget,
} from "./project-edit-dialog";
import {
  areProjectIconsEqual,
  normalizeProjectIconResponse,
} from "./project-icon";
import { ProjectTabFrame } from "./project-tab-frame";
import { ProjectTabIcon } from "./project-tab-icon";
import { useProjectActivity } from "./use-project-activity";

const PROJECT_TABS_END_DRAG_SPACE = 48;

export type ProjectTabItem = StandardTabItem & {
  awaitingAnswer: boolean;
  completed: boolean;
  hostId?: string;
  path: string;
  sparklesPalette: SparklesPaletteName | string[];
  streaming: boolean;
  worktreeBranch: string | null;
};

const useProjectIconScanner = ({
  appReady,
  projectIconScanSignature,
  updateProject,
}: {
  appReady: boolean;
  projectIconScanSignature: string;
  updateProject: ReturnType<typeof useIdeStore.getState>["updateProject"];
}) => {
  const projectIconScanSignatureRef = useRef("");

  useEffect(() => {
    if (
      !appReady ||
      !projectIconScanSignature ||
      projectIconScanSignatureRef.current === projectIconScanSignature
    ) {
      return;
    }

    projectIconScanSignatureRef.current = projectIconScanSignature;
    const abortController = new AbortController();
    const scanTargets = useIdeStore
      .getState()
      .projects.filter(
        // A chat folder has no icon of its own to find.
        (project) => project.icon?.source !== "custom" && !project.standalone,
      )
      .map((project) => ({
        hostId: getProjectHostId(project),
        id: project.id,
        path: project.path,
      }));

    for (const project of scanTargets) {
      void apiClient
        .projectIcon(
          { projectPath: project.path },
          { hostId: project.hostId, signal: abortController.signal },
        )
        // Icon detection is best effort; the tab keeps its current icon.
        .catch(() => null)
        .then((payload) => {
          if (!payload || abortController.signal.aborted) {
            return;
          }

          const nextIcon = normalizeProjectIconResponse(payload.icon);
          const currentProject = useIdeStore
            .getState()
            .projects.find((item) => item.id === project.id);

          if (
            !currentProject ||
            currentProject.icon?.source === "custom" ||
            currentProject.path !== project.path ||
            areProjectIconsEqual(currentProject.icon, nextIcon)
          ) {
            return;
          }

          updateProject(project.id, (current) =>
            current.path === project.path
              ? {
                  ...current,
                  icon: nextIcon,
                }
              : current,
          );
        })
        .catch((error: unknown) => {
          if (!abortController.signal.aborted) {
            console.warn("Unable to detect project icon:", error);
          }
        });
    }

    return () => abortController.abort();
  }, [appReady, projectIconScanSignature, updateProject]);
};

export const ProjectTabs = () => {
  const projectsT = useTranslations("projects");
  const appReady = useIdeStore((s) => s.appReady);
  const isMacOs = useIdeStore((s) => s.isMacOs);
  const openProjects = useIdeStore((s) => s.projects);
  const activeHostId = useIdeStore((s) => s.activeHostId);
  // Standalone chats have a view of their own; every other open project on
  // the active machine is a tab here.
  const projects = useMemo(
    () =>
      openProjects.filter(
        (project) =>
          isOrdinaryProject(project) && isProjectOnHost(project, activeHostId),
      ),
    [activeHostId, openProjects],
  );
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  // The strip belongs to the Code view; the Chats view has its own sidebar.
  const codeViewShown = useIdeStore(
    (s) =>
      shellViewOf(s.projects.find((p) => p.id === s.activeProjectId)) ===
      "code",
  );
  const setActiveProjectId = useIdeStore((s) => s.setActiveProjectId);
  const reorderProjects = useIdeStore((s) => s.reorderProjects);
  const closeProject = useIdeStore((s) => s.closeProject);
  const updateProject = useIdeStore((s) => s.updateProject);
  const chats = useIdeStore((s) => s.chats);
  const hosts = useIdeStore((s) => s.hosts);
  const {
    awaitingAnswer: awaitingAnswerProjectIds,
    completed: completedProjectIds,
    running: runningProjectIds,
  } = useProjectActivity();
  const accentColor = useUiStore((s) => s.accentColor);
  const accentSparklesPalette = useMemo(
    () => createAccentSparklesPalette(accentColor),
    [accentColor],
  );
  const projectIconScanSignature = projects
    .map((project) => `${project.id}\x00${project.path}`)
    .join("\x01");
  const editorDestinations = useProjectEditorDestinations(isMacOs);

  const [openProjectMenuId, setOpenProjectMenuId] = useState<string | null>(
    null,
  );
  const [editTarget, setEditTarget] = useState<ProjectEditTarget | null>(null);
  const [editValue, setEditValue] = useState("");
  const editingProject = projects.find(
    (project) => project.id === editTarget?.id,
  );

  useProjectIconScanner({
    appReady,
    projectIconScanSignature,
    updateProject,
  });

  const handleAddProject = useCallback(() => {
    setActiveProjectId(null);
  }, [setActiveProjectId]);

  const closeEditDialog = useCallback(() => {
    setEditTarget(null);
    setEditValue("");
  }, []);

  const handleEditSubmit = useCallback(
    async (changes: ProjectEditChanges, folder?: FolderEdit) => {
      const nextName = editValue.trim();
      if (!editingProject || !nextName) return null;
      const edit = (current: typeof editingProject) => ({
        ...current,
        ...changes,
        name: nextName === editTarget?.name ? current.name : nextName,
      });
      if (folder) {
        const problem = await changeProjectFolder(
          editingProject,
          folder.path,
          edit,
          folder.signal,
          folder.onCommit,
        );
        if (problem || folder.signal.aborted) return problem;
      } else {
        updateProject(editingProject.id, edit);
      }
      closeEditDialog();
      return null;
    },
    [closeEditDialog, editingProject, editTarget, editValue, updateProject],
  );

  const projectTabItems = useMemo<ProjectTabItem[]>(
    () =>
      projects.map((project) => {
        const awaitingAnswer = awaitingAnswerProjectIds.has(project.id);
        const completed =
          project.id !== activeProjectId && completedProjectIds.has(project.id);
        const leading = awaitingAnswer ? (
          <span
            className="flex size-4 shrink-0 items-center justify-center self-center leading-none"
            key={`${project.id}:awaiting-answer`}
          >
            <StatusDot
              aria-label={projectsT("projectAwaitingAnswer")}
              color="amber"
            />
          </span>
        ) : completed ? (
          <span
            className="flex size-4 shrink-0 items-center justify-center self-center leading-none"
            key={`${project.id}:completed`}
          >
            <StatusDot
              aria-label={projectsT("projectFinishedProcessing")}
              color="green"
            />
          </span>
        ) : project.hostId ? (
          // On an SSH host: the server icon, dimmed unless connected.
          <span
            className={cn(
              "flex size-4 shrink-0 items-center justify-center self-center leading-none",
              hosts[project.hostId]?.state === "connected"
                ? "text-muted-foreground"
                : "text-amber-500",
            )}
            key={`${project.id}:host:${project.hostId}`}
          >
            <Server className="size-3.5" />
          </span>
        ) : project.worktree && project.icon?.source !== "custom" ? (
          <span
            className="flex size-4 shrink-0 items-center justify-center self-center leading-none text-muted-foreground"
            key={`${project.id}:worktree:${project.worktree.branch}`}
          >
            <FolderTree className="size-3.5" />
          </span>
        ) : project.icon ? (
          <span
            className="relative flex size-4 shrink-0 items-center justify-center self-center leading-none"
            key={`${project.id}:${project.icon.path}:${project.icon.mtimeMs}`}
          >
            <ProjectTabIcon
              hostId={getProjectHostId(project)}
              icon={project.icon}
              projectName={project.name}
              projectPath={project.path}
            />
          </span>
        ) : null;

        const activeChatPalette =
          (
            chats.find(
              (chat) =>
                chat.id === project.ui.activeChatId &&
                chat.projectId === project.id &&
                chat.deletedAt === null,
            ) ??
            chats.find(
              (chat) =>
                chat.projectId === project.id && chat.deletedAt === null,
            )
          )?.sparklesPalette ?? DEFAULT_SPARKLES_PALETTE;

        return {
          awaitingAnswer,
          completed,
          hostId: project.hostId,
          id: project.id,
          label: project.name,
          leading,
          path: project.path,
          sparklesPalette:
            activeChatPalette === "accent"
              ? accentSparklesPalette
              : activeChatPalette,
          streaming: runningProjectIds.has(project.id),
          worktreeBranch: project.worktree?.branch ?? null,
        };
      }),
    [
      activeProjectId,
      accentSparklesPalette,
      awaitingAnswerProjectIds,
      chats,
      completedProjectIds,
      projectsT,
      projects,
      runningProjectIds,
      hosts,
    ],
  );

  const handleProjectReorder = useCallback(
    (fromIndex: number, toIndex: number) => {
      reorderProjects(fromIndex, toIndex);
    },
    [reorderProjects],
  );

  return (
    <>
      <div className="min-w-0 flex-1 [-webkit-app-region:drag]">
        {appReady && codeViewShown ? (
          <StandardTabs
            activeId={activeProjectId}
            after={
              projectTabItems.length > 0 ? (
                <Button
                  aria-label={projectsT("addProject")}
                  className="mb-px text-muted-foreground hover:text-foreground [-webkit-app-region:no-drag]"
                  onClick={handleAddProject}
                  size="icon-sm"
                  title={projectsT("addProject")}
                  variant="ghost"
                >
                  <Plus className="size-4 shrink-0" />
                </Button>
              ) : null
            }
            ariaLabel={projectsT("projects")}
            interactiveClassName="[-webkit-app-region:no-drag]"
            items={projectTabItems}
            onActivate={setActiveProjectId}
            onDoubleClick={(project) => {
              setOpenProjectMenuId(null);
              setEditTarget({ id: project.id, name: project.label });
              setEditValue(project.label);
            }}
            onReorder={handleProjectReorder}
            renderActions={(project) => (
              <ProjectActionsMenu
                closeProject={closeProject}
                destinations={editorDestinations(project)}
                isMacOs={isMacOs}
                open={openProjectMenuId === project.id}
                project={project}
                setOpen={(open) =>
                  setOpenProjectMenuId(open ? project.id : null)
                }
                setEditTarget={setEditTarget}
                setEditValue={setEditValue}
              />
            )}
            renderFrame={(project, tab) => (
              <ProjectTabFrame
                sparklesPalette={project.sparklesPalette}
                streaming={project.streaming && !project.awaitingAnswer}
              >
                {tab}
              </ProjectTabFrame>
            )}
            reservedEndWidth={
              projectTabItems.length > 0 ? PROJECT_TABS_END_DRAG_SPACE : 0
            }
          />
        ) : null}
      </div>

      {editingProject && (
        <ProjectEditDialog
          key={editingProject.id}
          project={editingProject}
          onClose={closeEditDialog}
          onSubmit={handleEditSubmit}
          onValueChange={setEditValue}
          value={editValue}
        />
      )}
    </>
  );
};
