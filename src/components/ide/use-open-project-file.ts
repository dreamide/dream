import { createContext, useCallback, useContext } from "react";
import type { ProjectScope } from "@/lib/project-resource-cache";
import { useIdeStore } from "./ide-store";
import { resolveProjectFilePath } from "./project-file-path";

/** A transcript keeps its Project even when another workspace takes focus. */
export const ChatFileProject = createContext<
  (ProjectScope & { projectId: string }) | null
>(null);

export const useOpenProjectFile = (filePath: string | null | undefined) => {
  const project = useContext(ChatFileProject);
  const canOpen = Boolean(
    project &&
      filePath &&
      resolveProjectFilePath(project.projectPath, filePath),
  );
  const open = useCallback(() => {
    if (canOpen && project && filePath) {
      useIdeStore.getState().openProjectFile(project.projectId, filePath);
    }
  }, [canOpen, filePath, project]);
  return { canOpen, open, project };
};
