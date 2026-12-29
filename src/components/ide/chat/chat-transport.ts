// The SDK always sees a complete stream. This transport owns host routing,
// replay offsets and the retained prefix, including fallback after a mismatch.
import { HOST_ROUTES, routePath } from "@dream/protocol/host-routes.js";
import { DefaultChatTransport, type UIMessage } from "ai";
import {
  fetchFromHost,
  hostRequestOptions,
  isTransientHostStatus,
} from "@/lib/connections/host-endpoint";
import { projectMessagesForRequest } from "./request-context";
import {
  createTurnStreamCache,
  TurnStreamMismatchError,
} from "./turn-stream-cache";

/** A session's `Chat` id is `chat:<chatId>`; the host knows the chat id. */
const CHAT_ID_PREFIX = "chat:";
export const sessionIdFor = (chatId: string) => `${CHAT_ID_PREFIX}${chatId}`;

const toHostChatId = (sessionId: string) =>
  sessionId.startsWith(CHAT_ID_PREFIX)
    ? sessionId.slice(CHAT_ID_PREFIX.length)
    : sessionId;

/** The chat a turn stream belongs to, for the turn stream cache. */
const CHAT_STREAM_HEADER = "x-dream-chat-stream";
export class ChatStreamUnavailableError extends Error {}

/**
 * The bytes of running turns read so far: a reconnect downloads only what
 * follows them (turn-stream-cache.ts).
 */
const turnStreams = createTurnStreamCache();
export const forgetChatStream = (chatId: string) => turnStreams.forget(chatId);

const chatFetch: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  const streamChatId = headers.get(CHAT_STREAM_HEADER);
  headers.delete(CHAT_STREAM_HEADER);
  // A reconnect asks for what follows the bytes this window holds.
  const resume =
    streamChatId &&
    typeof input === "string" &&
    (init?.method ?? "GET").toUpperCase() === "GET"
      ? turnStreams.cursor(streamChatId)
      : null;
  const target =
    resume && typeof input === "string"
      ? turnStreams.resumeUrl(input, resume)
      : input;
  // Sent as every request to a host is (host-endpoint.ts).
  const response = await fetchFromHost(target, { ...init, headers });
  if (isTransientHostStatus(response.status)) {
    await response.body?.cancel();
    throw new ChatStreamUnavailableError(
      `Chat stream unavailable (${response.status}).`,
    );
  }
  if (!streamChatId) return response;
  try {
    return turnStreams.read(streamChatId, response, resume);
  } catch (error) {
    if (!(error instanceof TurnStreamMismatchError)) throw error;
    // Asked again, the host sends the whole turn.
    throw new ChatStreamUnavailableError(error.message);
  }
};

/**
 * The URL, credential and headers of a chat request to the Host; with
 * `chatId`, its answer is a turn stream the turn stream cache keeps.
 */
const chatRequestOptions = (path: string, chatId?: string) => {
  const options = hostRequestOptions(path);
  return {
    ...options,
    headers: {
      ...options.headers,
      ...(chatId ? { [CHAT_STREAM_HEADER]: chatId } : {}),
    },
  };
};

class HostChatTransport extends DefaultChatTransport<UIMessage> {
  // The host replays from the start, including the same assistant message ID.
  // Reset the SDK's partial message so reconnecting does not duplicate parts.
  readonly resumeStreamIsReplay = true;
}

export const transport = new HostChatTransport({
  api: HOST_ROUTES.chatTurn.path,
  fetch: chatFetch,
  // A turn runs on the host, detached from the request: reconnecting asks
  // for the running turn's stream (204 when none runs), from where this
  // window's copy of it stops (chatFetch).
  prepareReconnectToStreamRequest: ({ id }) => {
    const chatId = toHostChatId(id);
    return chatRequestOptions(
      routePath(HOST_ROUTES.chatStream, { chatId }),
      chatId,
    );
  },
  prepareSendMessagesRequest: ({
    body,
    id,
    messageId,
    messages: requestMessages,
    trigger,
  }) => ({
    // To the host of the chat's project, with its credential.
    ...chatRequestOptions(HOST_ROUTES.chatTurn.path, toHostChatId(id)),
    body: {
      ...body,
      id,
      messageId,
      messages: projectMessagesForRequest(requestMessages),
      trigger,
    },
  }),
});
