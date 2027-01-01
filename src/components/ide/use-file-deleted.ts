import { useState } from "react";
import { projectResourceKey, useProjectResource } from "./project-resources";

/** The listing of the folder that holds `file`, a path in the Project. */
export const fileDirectoryKey = (projectPath: string, file: string) => {
  const slash = file.lastIndexOf("/");
  return projectResourceKey("directoryFiles", projectPath, {
    params: { directory: slash < 0 ? "." : file.slice(0, slash) },
  });
};

/**
 * Whether a file a message names is gone from its Project's folder. False
 * until that is known: a failed read never means a file was deleted. With no
 * `projectPath` or `file` there is nothing to ask.
 */
export const useFileDeleted = (
  projectPath: string | null,
  file: string | null,
  /** The message naming it is, or just was, being written. */
  streaming = false,
) => {
  const { data: files, version } = useProjectResource(
    projectPath && file ? fileDirectoryKey(projectPath, file) : null,
  );
  // A streamed result can arrive before the folder refresh it triggers.
  // Only a later listing can establish that this new file is gone.
  const [reported, setReported] = useState<{
    file: string;
    version: number | null;
  } | null>(null);
  if (projectPath && file && streaming && reported?.file !== file) {
    setReported({ file, version });
  }
  const predatesFile = reported?.file === file && reported.version === version;
  return (
    !!file &&
    (files?.removed?.has(file) ||
      (!predatesFile && files?.listed?.has(file) === false))
  );
};
