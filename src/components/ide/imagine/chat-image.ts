import { createContext, useContext } from "react";
import { type DirectoryFiles, projectResources } from "../project-resources";
import { fileDirectoryKey, useFileDeleted } from "../use-file-deleted";

/** Set by what opens a chat's images: its workspace, or the chat itself. */
export const ChatImages = createContext<{
  /** Null where nothing looks for deleted images. */
  projectPath: string | null;
  show: (file: string) => void;
} | null>(null);

/** A failed image download alone never means the file was deleted. */
export const useChatImage = (file: string | null, streaming = false) => {
  const images = useContext(ChatImages);
  const deleted = useFileDeleted(images?.projectPath ?? null, file, streaming);
  return {
    deleted,
    showImage: file && !deleted ? images?.show : undefined,
  };
};

/** Drop mounted previews as soon as the Host confirms deletion, before
 * refreshing the folder. A later file with this name can be shown again. */
export const removeChatImage = (projectPath: string, file: string) => {
  const key = fileDirectoryKey(projectPath, file);
  const files = projectResources.snapshot(key).data as
    | DirectoryFiles
    | undefined;
  projectResources.set(key, {
    ...files,
    removed: new Set(files?.removed).add(file),
  } satisfies DirectoryFiles);
};
