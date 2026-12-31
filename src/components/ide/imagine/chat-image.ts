import { createContext, useContext, useState } from "react";
import {
  type DirectoryFiles,
  projectResourceKey,
  projectResources,
  useProjectResource,
} from "../project-resources";

/** Only Imagine can open an image beside its chat. */
export const CollectionImages = createContext<{
  projectPath: string;
  show: (file: string) => void;
} | null>(null);

const directoryKey = (projectPath: string, file: string) => {
  const slash = file.lastIndexOf("/");
  return projectResourceKey("directoryFiles", projectPath, {
    params: { directory: slash < 0 ? "." : file.slice(0, slash) },
  });
};

/** A failed image download alone never means the file was deleted. */
export const useChatImage = (file: string | null, streaming = false) => {
  const collection = useContext(CollectionImages);
  const { data: files, version } = useProjectResource(
    collection && file ? directoryKey(collection.projectPath, file) : null,
  );
  // A streamed result can arrive before the folder refresh it triggers.
  // Only a later listing can establish that this new file is gone.
  const [reported, setReported] = useState<{
    file: string;
    version: number | null;
  } | null>(null);
  if (collection && file && streaming && reported?.file !== file) {
    setReported({ file, version });
  }
  const predatesImage = reported?.file === file && reported.version === version;
  const deleted =
    !!file &&
    (files?.removed?.has(file) ||
      (!predatesImage && files?.listed?.has(file) === false));
  return {
    deleted,
    showImage: file && !deleted ? collection?.show : undefined,
  };
};

/** Drop mounted previews as soon as the Host confirms deletion, before
 * refreshing the folder. A later file with this name can be shown again. */
export const removeChatImage = (projectPath: string, file: string) => {
  const key = directoryKey(projectPath, file);
  const files = projectResources.snapshot(key).data as
    | DirectoryFiles
    | undefined;
  projectResources.set(key, {
    ...files,
    removed: new Set(files?.removed).add(file),
  } satisfies DirectoryFiles);
};
