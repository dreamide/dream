import { isImageFile } from "@dream/protocol/image-files.js";
import { readImageRequest } from "@dream/protocol/image-requests.js";
import { isProviderId } from "@dream/protocol/provider-capabilities.js";
import type { UIMessage } from "ai";
import type { AiProvider } from "@/types/ide";
import {
  describeImage,
  getToolCallSource,
  getToolKind,
  type ToolLikePart,
} from "../assistant-message-tools";

/** One message that asked for images, and what came of it. */
export interface CollectionRequest {
  id: string;
  prompt: string;
  provider: AiProvider | null;
  /** The images it edited or built on. */
  references: string[];
  /** The images it made, relative to the collection's folder. */
  images: string[];
  /** Why images it asked for were not made, one per failed call. */
  errors: string[];
  /** Images still to come; 0 once its turn is over. */
  pending: number;
  /** What the agent said, when the turn is over and made no image. */
  reply: string | null;
}

export interface CollectionContents {
  /** Newest first. */
  requests: CollectionRequest[];
  /** Images no shown request made: added by hand, or by an earlier message. */
  others: string[];
}

const textOf = (message: UIMessage) =>
  message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n")
    .trim();

const providerOf = (messages: UIMessage[]): AiProvider | null => {
  for (const { metadata } of messages) {
    const provider = (metadata as { provider?: unknown } | undefined)?.provider;
    if (isProviderId(provider)) return provider;
  }
  return null;
};

/** A user message with the replies to it. */
const exchangesOf = (messages: readonly UIMessage[]) => {
  const exchanges: { asked: UIMessage; replies: UIMessage[] }[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      exchanges.push({ asked: message, replies: [] });
    } else if (message.role === "assistant") {
      exchanges.at(-1)?.replies.push(message);
    }
  }
  return exchanges;
};

/**
 * A collection's images by the request that made them, read from its chat.
 * `files` are the files in its folder, or null while they are not known;
 * `running` says the chat's last message is still being answered. A message
 * that asked for no image and made none is left out, and so is one whose
 * images are all gone.
 */
export const readCollection = ({
  files,
  messages,
  running,
}: {
  files: readonly string[] | null;
  messages: readonly UIMessage[];
  running: boolean;
}): CollectionContents => {
  const present = files ? new Set(files) : null;
  const claimed = new Set<string>();
  const requests: CollectionRequest[] = [];
  const exchanges = exchangesOf(messages);

  // Newest first, so an image changed in place belongs to its last request.
  for (let index = exchanges.length - 1; index >= 0; index -= 1) {
    const { asked, replies } = exchanges[index];
    const latest = index === exchanges.length - 1;
    const live = latest && running;
    const images: string[] = [];
    const errors: string[] = [];
    let calls = 0;
    let made = 0;

    for (const part of replies.flatMap((reply) => reply.parts)) {
      if (getToolKind(part) !== "image") continue;
      const call = part as ToolLikePart;
      const { file } = describeImage(getToolCallSource(call));
      if (call.errorText) errors.push(call.errorText);
      else if (!file) calls += 1;
      // The folder is listed a moment after an image lands in it, so the
      // latest request's images are shown before the list has them.
      if (!file) continue;
      made += 1;
      if (claimed.has(file)) continue;
      if (present && !present.has(file) && !latest) continue;
      claimed.add(file);
      images.push(file);
    }

    const request = readImageRequest(asked.metadata);
    if (images.length === 0 && errors.length === 0 && !calls) {
      if (!request || (made > 0 && !live)) continue;
    }
    const wanted = (request?.count ?? 0) - images.length - errors.length;
    const pending = live ? Math.max(wanted, calls) : 0;
    requests.push({
      errors,
      id: asked.id,
      images,
      pending,
      prompt: textOf(asked),
      provider: providerOf(replies),
      references: request?.references ?? [],
      reply:
        !live && images.length === 0 && errors.length === 0
          ? replies.map(textOf).filter(Boolean).at(-1) || null
          : null,
    });
  }

  return {
    others: (files ?? []).filter(
      (file) => isImageFile(file) && !claimed.has(file),
    ),
    requests,
  };
};
