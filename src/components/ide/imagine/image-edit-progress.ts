import { readImageEdit } from "@dream/protocol/image-edits.js";
import type { UIMessage } from "ai";
import {
  describeImage,
  getToolCallSource,
  getToolKind,
  type ToolLikePart,
} from "../assistant-message-tools";

/** The edit a chat's last message asks for, and what came of it so far. */
export interface ImageEditProgress {
  /** The message's id. */
  id: string;
  /** The image being changed. */
  file: string;
  made: string[];
  /** Why an image was not made. */
  error: string | null;
  /** What the agent said last. */
  reply: string | null;
}

/** Null when the chat's last message is no image edit. */
export const readImageEditProgress = (
  messages: readonly UIMessage[],
): ImageEditProgress | null => {
  const askedAt = messages.findLastIndex(({ role }) => role === "user");
  const asked = messages[askedAt];
  const edit = readImageEdit(asked?.metadata);
  if (!edit) return null;

  const made: string[] = [];
  let error: string | null = null;
  let reply: string | null = null;
  for (const part of messages
    .slice(askedAt + 1)
    .flatMap(({ parts }) => parts)) {
    if (part.type === "text") {
      reply = part.text.trim() || reply;
    } else if (getToolKind(part) === "image") {
      const call = part as ToolLikePart;
      const { file } = describeImage(getToolCallSource(call));
      if (file) made.push(file);
      error = call.errorText ?? error;
    }
  }
  return { error, file: edit.file, id: asked.id, made, reply };
};
