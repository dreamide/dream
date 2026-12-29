import { useCallback } from "react";
import { getDesktopApi } from "@/lib/electron";
import type { DesktopApi, DetectedEditor, ProjectConfig } from "@/types/ide";
import { useDetectedEditors } from "./use-detected-editors";

type ProjectDirectory = Pick<ProjectConfig, "path">;

export const projectEditorDestinations = (
  project: ProjectDirectory | null,
  editors: DetectedEditor[],
  desktop: Pick<DesktopApi, "openInEditor" | "externalOrigin"> | null,
) => {
  if (!desktop || desktop.externalOrigin || !project?.path) return [];

  return editors.map((editor) => ({
    editor,
    open: () =>
      desktop.openInEditor({
        editorId: editor.id,

        projectPath: project.path,
      }),
  }));
};

export type ProjectEditorDestination = ReturnType<
  typeof projectEditorDestinations
>[number];

/** Each displayed destination carries the same launch decision that admitted it. */
export const useProjectEditorDestinations = (isMacOs: boolean) => {
  const editors = useDetectedEditors(isMacOs);

  return useCallback(
    (project: ProjectDirectory | null) =>
      projectEditorDestinations(project, editors, getDesktopApi()),
    [editors],
  );
};
