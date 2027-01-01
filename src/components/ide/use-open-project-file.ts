import { useTranslations } from "next-intl";
import { createContext, useCallback, useContext } from "react";
import type { ProjectScope } from "@/lib/project-resource-cache";
import { useIdeStore } from "./ide-store";
import { resolveProjectFilePath } from "./project-file-path";

/**
 * Opens a file, by its path in the Project, beside the chat that names it.
 * Set by a workspace that has a viewer of its own instead of a Files panel.
 */
export const ChatFileViewer = createContext<((file: string) => void) | null>(
  null,
);

type FileProject = ProjectScope & {
  /** Opens a file in place of the Files panel (ChatFileViewer). */
  openFile?: (file: string) => void;
  projectId: string;
};

/** A transcript keeps its Project even when another workspace takes focus. */
export const ChatFileProject = createContext<FileProject | null>(null);

export const useOpenProjectFile = (filePath: string | null | undefined) => {
  const project = useContext(ChatFileProject);
  const file =
    project && filePath
      ? resolveProjectFilePath(project.projectPath, filePath)
      : null;
  const open = useCallback(() => {
    if (!project || !file) return;
    if (project.openFile) project.openFile(file);
    else useIdeStore.getState().openProjectFile(project.projectId, file);
  }, [file, project]);
  return { canOpen: file !== null, open, project };
};

/** What a button that opens `name` says: only some views have a Files panel. */
export const useOpenFileLabel = (project: FileProject | null, name: string) => {
  const assistantT = useTranslations("assistant");
  const commonT = useTranslations("common");
  return project?.openFile
    ? { named: `${commonT("open")}: ${name}`, title: commonT("open") }
    : {
        named: assistantT("openNamedInFiles", { name }),
        title: assistantT("openInFiles"),
      };
};
