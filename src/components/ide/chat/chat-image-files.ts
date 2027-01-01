import { getProjectRelativeFilePath } from "@dream/protocol/change-path.js";
import type { UIMessage } from "ai";
import {
  describeImage,
  getToolCallSource,
  getToolKind,
  type ToolLikePart,
} from "../assistant-message-tools";

/** An image tool call, and where in the Project its image is; null outside. */
export const describeProjectImage = (
  part: ToolLikePart,
  projectPath: string,
) => {
  const image = describeImage(getToolCallSource(part));
  if (image.file || !image.path) return { file: image.file, image };
  const relative = getProjectRelativeFilePath(image.path, projectPath);
  const inside = relative && relative !== image.path.replace(/\\/g, "/");
  return { file: inside ? relative : null, image };
};

/** The Project's images a chat created, oldest first. */
export const chatImageFiles = (
  messages: readonly UIMessage[],
  projectPath: string,
): string[] => {
  const files = new Set<string>();
  for (const { parts } of messages)
    for (const part of parts) {
      if (getToolKind(part) !== "image") continue;
      const call = part as ToolLikePart;
      if (call.state !== "output-available") continue;
      const { file } = describeProjectImage(call, projectPath);
      if (file) files.add(file);
    }
  return [...files];
};
