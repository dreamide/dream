/**
 * The chat runtime: owns one AI SDK `Chat` per conversation, outside React.
 *
 * A chat streams, persists its transcript and answers approvals whether or
 * not a `ChatPanel` is showing it. Panels are
 * views of the session's **live transcript** (`getChatSessionView`,
 * `watchChatSessionView`): its messages, at most once per
 * CHAT_STREAM_UPDATE_THROTTLE_MS, and its status and error at once. The
 * session reads its `Chat` once per update for itself and every panel.
 *
 * Messages reach a chat through Chat submission (chat-submission.ts), which
 * decides whether the chat takes one and then starts its turn here
 * (`followSubmission`). Store actions send through the submitter registered in
 * store/chat-submitter.ts; connection recovery reattaches running streams via
 * `reattachChatStreams` (bound at renderer startup).
 */

import { Chat } from "@ai-sdk/react";
import { isAiSdkApproval } from "@dream/protocol/agent-turn-contract.js";
import type { UIMessage } from "ai";
import { ApiError, apiClient } from "@/lib/api-client";
import { isTransientHostStatus } from "@/lib/connections/host-endpoint";
import {
  connectionRecovery,
  connectionSupervisor,
} from "@/lib/connections/runtime";
import { getActivityAttention } from "../activity-status";
import { getToolKind } from "../assistant-message-tools";
import { isChatRunning } from "../chat-activity";
import { mergeChatMessageHistories } from "../chat-message-history";
import { chatTurnOutcomes } from "../chat-turn-outcome";
import { chatIsAwaitingAnswer } from "../header/project-tab-status";
import { chatQueues, useIdeStore } from "../ide-store";
import { normalizeModelSpeed } from "../ide-types";
import {
  flushProjectPanelRefresh,
  scheduleProjectPanelRefresh,
} from "../project-panel-refresh";
import {
  addAskUserQuestionAnswerToMessages,
  preserveAskUserQuestionAnswers,
} from "./ask-user-question-answers";
import { CHAT_STREAM_UPDATE_THROTTLE_MS } from "./chat-constants";
import { chatT } from "./chat-translations";
import {
  ChatStreamUnavailableError,
  forgetChatStream,
  sessionIdFor,
  transport,
} from "./chat-transport";
import type { ChatMessageMetadata } from "./message-footer";
import type { ToolApprovalResponder } from "./tool-call-groups";
import { createTurnFollowing } from "./turn-following";

/** How long an unwatched, idle session is kept before it is dropped. */
export const CHAT_SESSION_IDLE_EVICT_MS = 30_000;

// ── Errors shown in a chat's banner ─────────────────────────────────────
// The banner's message is the Chat turn outcome's (chat-turn-outcome.ts).

/** Clears the banner and the `Chat`'s own error state. */
export const dismissChatError = (chatId: string) => {
  chatTurnOutcomes.reportError(chatId, null);
  sessions.get(chatId)?.chat.clearError();
};

// ── Sessions ────────────────────────────────────────────────────────────

export interface ChatSession {
  readonly chat: Chat<UIMessage>;
  readonly chatId: string;
}

/** What a panel shows of a session; a new object only when one changed. */
export interface ChatSessionView {
  readonly error: Error | undefined;
  readonly messages: UIMessage[];
  readonly status: Chat<UIMessage>["status"];
}

/**
 * A message on its way to the host. Panels see it in the live transcript at
 * once; it is never in the `Chat`'s own messages, so it is not saved, merged
 * or sent. The host saves the message under the same id, which replaces it.
 */
interface PendingMessage {
  /** The last message when it was sent, which it is shown after. */
  afterId: string | undefined;
  message: UIMessage;
  /** The messages last shown with it, and what they were made from. */
  shown: { from: UIMessage[]; messages: UIMessage[] } | null;
}

interface InternalChatSession extends ChatSession {
  evictTimer: ReturnType<typeof setTimeout> | null;
  lastFlushedMessages: UIMessage[];
  /** Metadata captured at submit, merged into the turn's final message. */
  pendingAssistantMetadata: ChatMessageMetadata | null;
  /** The message being sent, shown until the transcript has it. */
  pendingMessage: PendingMessage | null;
  refreshedWriteEvents: Set<string>;
  releaseTranscript: () => void;
  /** Panels (or other watchers) currently showing this session. */
  retainCount: number;
  unsubscribeMessages: () => void;
  /** The live transcript, as last published. */
  view: ChatSessionView;
  /** Shown panels, told when `view` changes. */
  viewWatchers: Set<() => void>;
}

const sessions = new Map<string, InternalChatSession>();

const isChatProcessing = (chat: Chat<UIMessage>) =>
  chat.status === "submitted" || chat.status === "streaming";

const findChatConfig = (chatId: string) =>
  useIdeStore.getState().chats.find((chat) => chat.id === chatId);

const handleSessionError = (session: InternalChatSession, error: Error) => {
  // Provider errors arrive as ordinary Errors. A fetch/body failure means
  // only this observer was lost; the host still owns the turn.
  if (
    error instanceof TypeError ||
    error instanceof ChatStreamUnavailableError ||
    (error instanceof ApiError && isTransientHostStatus(error.status))
  ) {
    turnFollowing.lost(session.chatId);
    chatTurnOutcomes.reportError(session.chatId, error.message);
    connectionSupervisor.report("unreachable", error.message);
    return;
  }
  turnFollowing.failed(session.chatId);
  handleChatError(session.chatId, error);
};

const handleChatError = (chatId: string, error: Error) => {
  console.error("[chat error]", error);

  // The server-side onError already enriches the message, so error.message
  // should be descriptive. Guard against edge cases where only the generic
  // class name "Error" comes through.
  const message =
    error.message && error.message !== "Error"
      ? error.message
      : error.cause instanceof Error && error.cause.message
        ? error.cause.message
        : chatT("unexpectedError");
  // On the banner at once; the turn's status once it has ended.
  chatTurnOutcomes.ended(chatId, "failed", message);
};

const handleChatFinish = (
  session: InternalChatSession,
  {
    isAbort,
    isDisconnect,
    isError,
    message,
  }: {
    isAbort: boolean;
    isDisconnect: boolean;
    isError: boolean;
    message: UIMessage;
  },
) => {
  const { chat, chatId } = session;
  if (isDisconnect || (isError && turnFollowing.isLost(chatId))) {
    turnFollowing.lost(chatId);
    flushSession(session);
    return;
  }
  // A stream that stalled after its turn ended was dropped: the turn is
  // done, and the follow settles on the saved transcript (onSettled).
  if (isAbort && turnFollowing.isEnded(chatId)) return;
  if (isError) chatTurnOutcomes.ended(chatId, "failed");
  else if (isAbort) chatTurnOutcomes.ended(chatId, "interrupted");
  else {
    // A turn that ends asking its user something waits on them.
    chatTurnOutcomes.attention(chatId, getActivityAttention([message]));
    chatTurnOutcomes.ended(chatId, "finished");
  }

  const metadata = message.metadata as ChatMessageMetadata | undefined;
  const pendingMetadata = session.pendingAssistantMetadata;
  session.pendingAssistantMetadata = null;
  const completedAt = new Date().toISOString();
  const messageMetadata =
    (message.metadata as Record<string, unknown> | undefined) ?? {};
  const finalAssistantMessage: UIMessage = {
    ...message,
    metadata: {
      ...messageMetadata,
      ...(pendingMetadata ?? {}),
      ...(metadata?.usage ? { usage: metadata.usage } : {}),
      completedAt:
        typeof metadata?.completedAt === "string" && metadata.completedAt
          ? metadata.completedAt
          : completedAt,
      createdAt:
        typeof metadata?.createdAt === "string" && metadata.createdAt
          ? metadata.createdAt
          : pendingMetadata?.createdAt || completedAt,
      startedAt:
        typeof metadata?.startedAt === "string" && metadata.startedAt
          ? metadata.startedAt
          : pendingMetadata?.startedAt ||
            pendingMetadata?.createdAt ||
            (typeof metadata?.createdAt === "string" && metadata.createdAt
              ? metadata.createdAt
              : completedAt),
    },
  };

  const latestMessages = chat.messages;
  const nextMessages = mergeChatMessageHistories(
    latestMessages,
    preserveAskUserQuestionAnswers([finalAssistantMessage], latestMessages),
  );
  chat.messages = nextMessages;
  // The `Chat` keeps its own copy of the array, so read it back: that copy is
  // what a later flush compares against.
  session.lastFlushedMessages = chat.messages;
  useIdeStore.getState().setMessagesForChat(chatId, nextMessages);

  const remoteConversationId = metadata?.remoteConversationId?.trim();
  if (!remoteConversationId) {
    return;
  }

  useIdeStore.getState().updateChat(chatId, (current) => {
    const state = useIdeStore.getState();
    const projectPath = [...state.projects, ...state.closedProjects].find(
      (project) => project.id === current.projectId,
    )?.path;

    return {
      ...current,
      remoteConversationId,
      remoteConversationModel:
        metadata?.remoteConversationModel ?? current.model,
      remoteConversationModelSpeed: normalizeModelSpeed(
        metadata?.remoteConversationModelSpeed ?? current.modelSpeed,
      ),
      remoteConversationProjectPath:
        metadata?.remoteConversationProjectPath ??
        projectPath ??
        current.remoteConversationProjectPath,
    };
  });
};

/** The session's messages with the one being sent, as panels show them. */
const shownMessagesOf = ({ chat, pendingMessage }: InternalChatSession) => {
  const { messages } = chat;
  if (
    !pendingMessage ||
    messages.some((message) => message.id === pendingMessage.message.id)
  )
    return messages;
  if (pendingMessage.shown?.from !== messages) {
    const after = messages.findLastIndex(
      (message) => message.id === pendingMessage.afterId,
    );
    // Its answer can stream here before the transcript with it is read.
    const index =
      after !== -1
        ? after + 1
        : pendingMessage.afterId === undefined
          ? 0
          : messages.length;
    pendingMessage.shown = {
      from: messages,
      messages: messages.toSpliced(index, 0, pendingMessage.message),
    };
  }
  return pendingMessage.shown.messages;
};

const showPendingMessage = (
  session: InternalChatSession,
  message: UIMessage,
) => {
  session.pendingMessage = {
    afterId: session.chat.messages.at(-1)?.id,
    message,
    shown: null,
  };
  publishSessionView(session);
};

const dropPendingMessage = (session: InternalChatSession) => {
  if (!session.pendingMessage) return;
  session.pendingMessage = null;
  publishSessionView(session);
};

/**
 * Publishes the session's live transcript to its shown panels when it
 * changed. Runs on every (throttled) messages update and every status or
 * error change, whether or not a panel is shown.
 */
const publishSessionView = (session: InternalChatSession) => {
  const { chat, view } = session;
  const messages = shownMessagesOf(session);
  if (
    view.messages === messages &&
    view.status === chat.status &&
    view.error === chat.error
  )
    return;
  session.view = {
    error: chat.error,
    messages,
    status: chat.status,
  };
  for (const watcher of [...session.viewWatchers]) watcher();
};

/** Reacts to every (throttled) change of a session's messages. */
const observeSessionMessages = (session: InternalChatSession) => {
  const { chat, chatId } = session;
  const messages = chat.messages;
  // Bytes arrived: a stream lost before is live again.
  if (chat.status === "streaming" && turnFollowing.receiving(chatId)) {
    dismissChatError(chatId);
  }

  useIdeStore
    .getState()
    .setChatAwaitingAnswer(chatId, chatIsAwaitingAnswer(messages));
  chatTurnOutcomes.attention(chatId, getActivityAttention(messages));

  const config = findChatConfig(chatId);

  // Only the live tail can gain new write results. Avoid walking the entire
  // transcript on every stream update, then coalesce bursts across every chat
  // in the project before refreshing Git and the file tree.
  const latestMessage = messages.at(-1);
  if (config && latestMessage?.role === "assistant") {
    let shouldRefreshProjectPanels = false;
    latestMessage.parts.forEach((part, partIndex) => {
      const kind = getToolKind(part);
      if (
        (kind !== "write" && kind !== "image") ||
        (part as Record<string, unknown>).state !== "output-available"
      ) {
        return;
      }

      const writeRefreshKey = `${chatId}:${latestMessage.id}:${partIndex}`;
      if (!session.refreshedWriteEvents.has(writeRefreshKey)) {
        session.refreshedWriteEvents.add(writeRefreshKey);
        shouldRefreshProjectPanels = true;
      }
    });

    if (shouldRefreshProjectPanels) {
      scheduleProjectPanelRefresh(config.projectId);
    }
  }
};

const isSessionBusy = (session: InternalChatSession) => {
  const state = useIdeStore.getState();
  const { chatId } = session;
  return (
    isChatProcessing(session.chat) ||
    Boolean(state.streamingChatIds[chatId]) ||
    Boolean(state.awaitingAnswerChatIds[chatId])
  );
};

const disposeSession = (session: InternalChatSession) => {
  if (sessions.get(session.chatId) !== session) {
    return;
  }

  sessions.delete(session.chatId);
  if (session.evictTimer !== null) {
    clearTimeout(session.evictTimer);
    session.evictTimer = null;
  }
  turnFollowing.forget(session.chatId);
  forgetChatStream(session.chatId);
  session.unsubscribeMessages();
  flushSession(session);
  session.releaseTranscript();
  useIdeStore.getState().setChatAwaitingAnswer(session.chatId, false);
  chatTurnOutcomes.reportError(session.chatId, null);
};

const scheduleEviction = (session: InternalChatSession) => {
  if (session.evictTimer !== null || session.retainCount > 0) {
    return;
  }

  session.evictTimer = setTimeout(() => {
    session.evictTimer = null;
    if (session.retainCount > 0) {
      return;
    }
    if (isSessionBusy(session)) {
      // Looked at again when the turn ends (turn following's `onSettled`).
      return;
    }
    disposeSession(session);
  }, CHAT_SESSION_IDLE_EVICT_MS);
};

/**
 * The session's live transcript as last published: what a shown panel
 * renders. Reading it never sees a change the session has not published.
 */
export const getChatSessionView = (chatId: string): ChatSessionView =>
  (getChatSession(chatId) as InternalChatSession).view;

/**
 * Calls `onChange` whenever the session's live transcript is published
 * anew, until the returned function is called. A panel watches only while
 * it is shown.
 */
export const watchChatSessionView = (chatId: string, onChange: () => void) => {
  const session = getChatSession(chatId) as InternalChatSession;
  session.viewWatchers.add(onChange);
  return () => {
    session.viewWatchers.delete(onChange);
  };
};

const watchNothing = () => () => {};

/**
 * How a panel subscribes to its session's live transcript: while `visible`,
 * told of every published change; otherwise never.
 */
export const subscribeLiveTranscript =
  (chatId: string, visible: boolean) => (onChange: () => void) =>
    visible ? watchChatSessionView(chatId, onChange) : watchNothing();

/** The session for `chatId`, created on first use. */
export const getChatSession = (chatId: string): ChatSession => {
  const existing = sessions.get(chatId);
  if (existing) {
    return existing;
  }

  startChatRuntime();

  const initialMessages = useIdeStore.getState().messagesByChatId[chatId] ?? [];
  const session: InternalChatSession = {
    chat: new Chat<UIMessage>({
      id: sessionIdFor(chatId),
      messages: initialMessages,
      onError: (error) => handleSessionError(session, error),
      onFinish: (options) => handleChatFinish(session, options),
      transport,
    }),
    chatId,
    evictTimer: null,
    lastFlushedMessages: initialMessages,
    pendingAssistantMetadata: null,
    pendingMessage: null,
    refreshedWriteEvents: new Set(),
    releaseTranscript: useIdeStore.getState().retainChatTranscript(chatId),
    retainCount: 0,
    unsubscribeMessages: () => {},
    view: { error: undefined, messages: initialMessages, status: "ready" },
    viewWatchers: new Set(),
  };
  // The `Chat` copies the array it is given; compare flushes against its copy.
  session.lastFlushedMessages = session.chat.messages;
  publishSessionView(session);
  const unsubscribes = [
    session.chat["~registerMessagesCallback"](() => {
      publishSessionView(session);
      observeSessionMessages(session);
    }, CHAT_STREAM_UPDATE_THROTTLE_MS),
    session.chat["~registerStatusCallback"](() => publishSessionView(session)),
    session.chat["~registerErrorCallback"](() => publishSessionView(session)),
  ];
  session.unsubscribeMessages = () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
  sessions.set(chatId, session);
  // A session nobody ends up watching (e.g. an abandoned render) is dropped.
  scheduleEviction(session);
  // A turn already running on the host (started by another window, or by
  // this one before a reload) is followed from where it is.
  turnFollowing.follow(session);
  return session;
};

/**
 * Following host turns into sessions (turn-following.ts): what a follow
 * does is this runtime's.
 */
const turnFollowing = createTurnFollowing<InternalChatSession>({
  canFollow: (chatId) =>
    Boolean(useIdeStore.getState().hostRunningChatIds[chatId]) &&
    connectionRecovery.canConnect(),
  isCurrent: (session) => sessions.get(session.chatId) === session,
  isStreaming: (session) => isChatProcessing(session.chat),
  stopStream: (session) => void session.chat.stop(),
  follow: async (session) => {
    const { chatId } = session;
    const state = useIdeStore.getState();
    // After a reload there may be no transcript yet. Load it before marking
    // the session as streaming, which prevents the cache from loading it.
    if (Object.hasOwn(state.messagesByChatId, chatId)) {
      await state.applyCatalogTranscript(chatId);
    } else {
      await state.loadRecentMessagesForChat(chatId);
    }
    if (
      sessions.get(chatId) !== session ||
      !useIdeStore.getState().hostRunningChatIds[chatId] ||
      !connectionRecovery.canConnect()
    )
      return false;
    const messages = useIdeStore.getState().messagesByChatId[chatId] ?? [];
    session.chat.messages = mergeChatMessageHistories(
      session.chat.messages,
      messages,
    );
    useIdeStore.getState().setChatStreaming(chatId, true);
    chatTurnOutcomes.started(chatId);
    await session.chat.resumeStream();
    if (session.chat.status !== "ready") return false;
    dismissChatError(chatId);
    // A 204 or completed stream may have overtaken the socket's turn-end
    // event. Refresh the authoritative running set as well as the text.
    if (useIdeStore.getState().hostRunningChatIds[chatId])
      await useIdeStore.getState().refreshHostCatalog();
    return true;
  },
  onError: (session, error) => handleSessionError(session, error),
  onSettled: (session) => {
    const { chatId } = session;
    // Dropped after its turn ended: finished. Otherwise this window only
    // stopped following, and the host says how the turn ends.
    chatTurnOutcomes.ended(
      chatId,
      turnFollowing.isEnded(chatId) ? "finished" : undefined,
    );
    useIdeStore.getState().setChatStreaming(chatId, false);
    const projectId = findChatConfig(chatId)?.projectId;
    if (projectId) flushProjectPanelRefresh(projectId);
    void useIdeStore.getState().applyCatalogTranscript(chatId);
    void chatQueues.refresh(chatId);
    scheduleEviction(session);
  },
});

/**
 * Follows every running turn again, on a fresh stream: after the client was
 * suspended or offline, a stream that still looks open may be dead. A
 * stream being followed is dropped (only this window stops following it;
 * the host's turn runs on) and resumed from the host; one whose turn is
 * running but not followed is resumed.
 */
export const reattachChatStreams = () => {
  turnFollowing.reattach(sessions.values());
};

/**
 * Stops the chat's running turn on the host. Dropping the request (the AI
 * SDK's `stop`) only stops this window following it.
 */
export const stopChatTurn = (chatId: string) => {
  void apiClient.stopChatTurn({ chatId }).catch((error: unknown) => {
    console.warn(`Unable to stop the turn in chat ${chatId}.`, error);
  });
};

/**
 * Keeps the session alive while something shows it. Returns the release
 * function; an idle session is dropped a while after its last release.
 */
export const retainChatSession = (chatId: string) => {
  const session = getChatSession(chatId) as InternalChatSession;
  session.retainCount += 1;
  if (session.evictTimer !== null) {
    clearTimeout(session.evictTimer);
    session.evictTimer = null;
  }

  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    session.retainCount -= 1;
    flushSession(session);
    scheduleEviction(session);
  };
};

const flushSession = (session: InternalChatSession) => {
  const messages = session.chat.messages;
  if (messages.length === 0 || messages === session.lastFlushedMessages) {
    return;
  }

  session.lastFlushedMessages = messages;
  useIdeStore.getState().setMessagesForChat(session.chatId, messages);
};

/** Saves the session's latest messages when they have not been saved yet. */
export const flushChatSession = (chatId: string) => {
  const session = sessions.get(chatId);
  if (session) {
    flushSession(session);
  }
};

// ── Tool approvals ──────────────────────────────────────────────────────

export const respondToToolApproval = (
  chatId: string,
  response: Parameters<ToolApprovalResponder>[0],
) => {
  const session = getChatSession(chatId) as InternalChatSession;
  const { chat } = session;

  apiClient
    .toolApprovalResponse({
      chatId,
      approved: response.approved,
      id: response.id,
      reason: response.reason ?? null,
      scope: response.scope ?? "once",
    })
    .then((result) => {
      if (!result.handled) throw new Error(chatT("approvalExpired"));
      const messagesWithAnswer = addAskUserQuestionAnswerToMessages(
        chat.messages,
        response,
      );
      if (messagesWithAnswer !== chat.messages) {
        chat.messages = messagesWithAnswer;
        session.lastFlushedMessages = chat.messages;
        useIdeStore.getState().setMessagesForChat(chatId, messagesWithAnswer);
      }
      if (!isAiSdkApproval(response.id)) {
        void Promise.resolve(
          chat.addToolApprovalResponse({
            approved: response.approved,
            id: response.id,
            reason: response.reason,
          }),
        ).catch((error: unknown) =>
          console.debug("[tool approval ai-sdk response]", error),
        );
      }
    })
    .catch((error) => {
      handleChatError(chatId, error);
      console.error("[tool approval response]", error);
    });
};

// ── Starting a turn ─────────────────────────────────────────────────────

const queueRunsOf = (chatId: string) =>
  chatQueues.views.getState().get(chatId)?.queue?.runs ?? [];

const isLiveRun = ({ status }: { status: string }) =>
  status === "running" || status === "waiting";

/** A message sent now waits in the chat's queue, shown after the transcript. */
const wouldQueue = (chatId: string) =>
  isChatRunning(useIdeStore.getState(), chatId) ||
  queueRunsOf(chatId).some((run) => run.status === "queued");

/** Show an optimistic message while its submission is pending. On receipt
 * reconcile even short turns that already finished before we could follow. */
export const followSubmission = async (
  chatId: string,
  message: UIMessage,
  submit: () => Promise<void>,
): Promise<void> => {
  const session = getChatSession(chatId) as InternalChatSession;
  if (!wouldQueue(chatId)) showPendingMessage(session, message);
  try {
    await submit();
  } catch (error) {
    dropPendingMessage(session);
    throw error;
  }
  await chatQueues.refresh(chatId);
  // Very short turns can finish before a stream subscription is established.
  await useIdeStore.getState().applyCatalogTranscript(chatId);
  // A turn that has just started may not have saved its message yet: it
  // stays shown until the turn ends. Any other is in the transcript by now,
  // or in the queue.
  if (
    !queueRunsOf(chatId).some((run) => run.id === message.id && isLiveRun(run))
  )
    dropPendingMessage(session);
  turnFollowing.follow(session);
};

// ── Store wiring ────────────────────────────────────────────────────────

/** Brings a session up to date with a transcript the store loaded or saved. */
const syncSessionFromStore = (
  session: InternalChatSession,
  storeMessages: UIMessage[],
) => {
  const merged = mergeChatMessageHistories(
    storeMessages,
    session.chat.messages,
  );
  if (!isChatProcessing(session.chat)) {
    session.chat.messages = storeMessages;
    session.lastFlushedMessages = session.chat.messages;
    return;
  }
  if (merged !== session.chat.messages) {
    session.chat.messages = merged;
  }
  if (merged === storeMessages) {
    // Nothing newer than what the store already holds.
    session.lastFlushedMessages = session.chat.messages;
  }
};

let stopRuntime: (() => void) | null = null;

/** Idempotent. Returns a function that stops the runtime (used by tests). */
export const startChatRuntime = () => {
  if (stopRuntime) {
    return stopRuntime;
  }

  const unsubscribe = useIdeStore.subscribe((state, previous) => {
    if (state.hostRunningChatIds !== previous.hostRunningChatIds) {
      for (const session of sessions.values()) {
        if (
          state.hostRunningChatIds[session.chatId] &&
          !previous.hostRunningChatIds[session.chatId]
        ) {
          turnFollowing.follow(session, { newTurn: true });
        } else if (
          !state.hostRunningChatIds[session.chatId] &&
          previous.hostRunningChatIds[session.chatId]
        ) {
          turnFollowing.ended(session.chatId);
          // Sending drops its own when the message is not in this turn.
          if (!state.sendingChatIds[session.chatId])
            dropPendingMessage(session);
        }
      }
    }

    if (state.messagesByChatId !== previous.messagesByChatId) {
      for (const session of sessions.values()) {
        const storeMessages = state.messagesByChatId[session.chatId];
        if (
          storeMessages &&
          storeMessages !== previous.messagesByChatId[session.chatId]
        ) {
          syncSessionFromStore(session, storeMessages);
        }
      }
    }

    if (state.chats !== previous.chats) {
      const chatIds = new Set(state.chats.map((chat) => chat.id));
      for (const session of [...sessions.values()]) {
        if (!chatIds.has(session.chatId)) {
          // The chat is gone for good (e.g. its worktree was purged).
          if (isChatProcessing(session.chat)) {
            void session.chat.stop();
          }
          disposeSession(session);
        }
      }
    }
  });

  const flushAll = () => {
    for (const session of sessions.values()) {
      flushSession(session);
    }
  };
  const hasWindow = typeof window !== "undefined";
  if (hasWindow) {
    window.addEventListener("blur", flushAll);
    window.addEventListener("pagehide", flushAll);
    window.addEventListener("beforeunload", flushAll);
  }

  stopRuntime = () => {
    stopRuntime = null;
    unsubscribe();
    if (hasWindow) {
      window.removeEventListener("blur", flushAll);
      window.removeEventListener("pagehide", flushAll);
      window.removeEventListener("beforeunload", flushAll);
    }
    for (const session of [...sessions.values()]) {
      disposeSession(session);
    }
  };

  return stopRuntime;
};
