import type { LanguageModelUsage, UIMessage } from "ai";
import { useTranslations } from "next-intl";
import {
  type CSSProperties,
  type FormEvent,
  type KeyboardEventHandler,
  type PointerEvent as ReactPointerEvent,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useStore } from "zustand";
import dreamSvg from "@/assets/dream.svg";
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import type { PromptInputMessage } from "@/components/ai-elements/prompt-input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useProjectGitStatus } from "@/hooks/use-project-git-status";
import { getUsageReasoningTokens } from "@/lib/ai-usage";
import { connectionSupervisor } from "@/lib/connections/runtime";
import { getModelContextWindow } from "@/lib/models";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { ScheduleButton } from "./bots/schedule-button";
import { ScheduleForm } from "./bots/schedule-form";
import { ScheduleNote } from "./bots/schedule-note";
import { useScheduleChatSeen } from "./bots/schedule-seen";
import { useSchedulesStore } from "./bots/schedules-store";
import {
  CHAT_CONTENT_BOTTOM_PADDING_PX,
  ChatMessage,
  type ChatMessageMetadata,
  type EditTarget,
  type ToolApprovalResponder,
} from "./chat";
import { ChatComposer } from "./chat/chat-composer";
import {
  chatDrafts,
  promptHistoryOf,
  useChatAttachmentState,
  useChatDraft,
} from "./chat/chat-drafts";
import { ChatErrorBanner } from "./chat/chat-error-banner";
import { ChatImageViewer } from "./chat/chat-image-viewer";
import { resolveChatModelSelection } from "./chat/chat-model-selection";
import { ChatPanelHeader } from "./chat/chat-panel-header";
import {
  useChatAutoScroll,
  useChatModelOptions,
  useChatSession,
  useLiveTranscript,
} from "./chat/chat-panel-hooks";
import { ChatQueue } from "./chat/chat-queue";
import {
  dismissChatError,
  respondToToolApproval,
  stopChatTurn,
} from "./chat/chat-runtime";
import { sendChatMessage } from "./chat/chat-submission";
import type { ContinueChatPopoverContext } from "./chat/continue-chat-popover";
import { EditChatDialog } from "./chat/edit-chat-dialog";
import { estimateStableMessages } from "./chat/message-token-estimate";
import {
  SessionFilesProvider,
  useSessionFilesByMessage,
} from "./chat/session-files";
import { useStableMessages } from "./chat/stable-messages";
import { getLatestChatTodoSummary } from "./chat/todo-list";
import {
  CHAT_TRANSCRIPT_WINDOW_SIZE,
  getTranscriptWindow,
} from "./chat/transcript-window";
import { isChatRunning } from "./chat-activity";
import { chatTurnOutcomes, useChatTurnOutcomes } from "./chat-turn-outcome";
import { HostAwayNotice, useHostAway } from "./connection/host-away-notice";
import { chatQueues, useIdeStore } from "./ide-store";
import {
  isBotProject,
  isCollectionProject,
  isStandaloneChatProject,
  viewOf,
} from "./project-kind";
import { ProjectBranchFooter } from "./project-status-bar";
import { RunSavedPromptSubmenu } from "./saved-prompts/run-saved-prompt-submenu";
import { ChatFileProject, ChatFileViewer } from "./use-open-project-file";
import { WORKSPACE_VIEWPORT_BACKGROUND } from "./workspace";

const CHAT_PANEL_BACKGROUND_STYLE: CSSProperties = {
  backgroundColor: WORKSPACE_VIEWPORT_BACKGROUND,
};
const CHAT_HISTORY_MESSAGE_STYLE: CSSProperties = {
  containIntrinsicSize: "auto 180px",
  contentVisibility: "auto",
};
const INITIAL_TRANSCRIPT_WINDOW_SIZE = 8;
const TRANSCRIPT_HYDRATION_STEP = 8;
const CHAT_CONVERSATION_FADE_HEIGHT_PX = 24;
const CHAT_CONVERSATION_FADE_HORIZONTAL_INSET =
  "max(0px, calc((100% - 700px) / 2))";
const CHAT_CONVERSATION_FADE_RIGHT_INSET =
  "max(12px, calc((100% - 700px) / 2))";
const CLAUDE_SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const CHAT_CONVERSATION_TOP_FADE_STYLE: CSSProperties = {
  background: `linear-gradient(to bottom, ${WORKSPACE_VIEWPORT_BACKGROUND} 0%, transparent 100%)`,
  height: CHAT_CONVERSATION_FADE_HEIGHT_PX,
  left: CHAT_CONVERSATION_FADE_HORIZONTAL_INSET,
  right: CHAT_CONVERSATION_FADE_RIGHT_INSET,
};
const CHAT_CONVERSATION_BOTTOM_FADE_STYLE: CSSProperties = {
  background: `linear-gradient(to top, ${WORKSPACE_VIEWPORT_BACKGROUND} 0%, transparent 100%)`,
  height: CHAT_CONVERSATION_FADE_HEIGHT_PX,
  left: CHAT_CONVERSATION_FADE_HORIZONTAL_INSET,
  right: CHAT_CONVERSATION_FADE_RIGHT_INSET,
};

const getUsageContextTokens = (usage: LanguageModelUsage) => {
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) {
    return undefined;
  }

  return (
    (usage.inputTokens ?? 0) +
    (usage.outputTokens ?? 0) +
    getUsageReasoningTokens(usage)
  );
};

// A turn's exact input usage already includes the previous chat history.
// Summing exact usage across turns double-counts older messages, so the latest
// assistant usage is the best exact snapshot of current context pressure.
const getLatestAssistantMetadata = (messages: UIMessage[]) => {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "assistant") {
      continue;
    }

    const metadata = message.metadata as ChatMessageMetadata | undefined;
    if (metadata) {
      return metadata;
    }
  }

  return undefined;
};

export const ChatPanel = ({
  canCloseChat = false,
  isActive,
  isProjectActive = isActive,
  readOnly = false,
  onActivateChat,
  onCloseChat,
  onCloseOtherChats,
  onHeaderPointerDown,
  project,
  chat,
}: {
  canCloseChat?: boolean;
  isActive: boolean;
  isProjectActive?: boolean;
  readOnly?: boolean;
  onActivateChat?: () => void;
  onCloseChat?: () => void;
  onCloseOtherChats?: () => void;
  onHeaderPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  project: ProjectConfig;
  chat: ChatConfig;
}) => {
  const chatT = useTranslations("chat");
  const commonT = useTranslations("common");
  const imagineT = useTranslations("imagine");
  const workspaceT = useTranslations("workspace");
  const { git: hasGit, panels: hasPanels } = viewOf(project);
  const openFile = useContext(ChatFileViewer);
  // With no Files panel or viewer to open them in, file names are plain text.
  const fileProject = useMemo(
    () =>
      hasPanels || openFile
        ? {
            openFile: openFile ?? undefined,
            projectId: project.id,
            projectPath: project.path,
          }
        : null,
    [hasPanels, openFile, project.id, project.path],
  );
  const panelDomId = `chat-panel-${chat.id}`;
  const conversationDomId = `chat-conversation-${chat.id}`;
  const conversationContentDomId = `chat-conversation-content-${chat.id}`;
  const promptDomId = `chat-prompt-${chat.id}`;
  const promptInputDomId = `chat-prompt-input-${chat.id}`;
  const settings = useIdeStore((s) => s.settings);
  const messagesLoaded = useIdeStore((s) =>
    Object.hasOwn(s.messagesByChatId, chat.id),
  );
  const loadMessagesForChat = useIdeStore((s) => s.loadRecentMessagesForChat);
  const hostAway = useHostAway(project);
  const hostReady = hostAway === null;
  const [transcriptLoadFailed, setTranscriptLoadFailed] = useState(false);
  const transcriptLoad = useRef<Promise<UIMessage[]> | null>(null);
  const retryTranscript = useCallback(() => {
    if (messagesLoaded || !hostReady) return;
    setTranscriptLoadFailed(false);
    const request = loadMessagesForChat(chat.id);
    transcriptLoad.current = request;
    void request.catch(() => {
      if (transcriptLoad.current === request) setTranscriptLoadFailed(true);
    });
  }, [chat.id, hostReady, loadMessagesForChat, messagesLoaded]);
  const page = useIdeStore((s) => s.transcriptPageByChatId[chat.id]);
  const isTitleGenerating = useIdeStore(
    (s) => !!s.titleGeneratingChatIds[chat.id],
  );
  const updateChat = useIdeStore((s) => s.updateChat);
  const deleteChat = useIdeStore((s) => s.deleteChat);
  const toggleChatPinned = useIdeStore((s) => s.toggleChatPinned);
  const addProjectTerminal = useIdeStore((s) => s.addProjectTerminal);
  const localError = useChatTurnOutcomes((s) => s.errors[chat.id] ?? null);
  const setLocalError = useCallback(
    (message: string | null) => chatTurnOutcomes.reportError(chat.id, message),
    [chat.id],
  );
  const { branch: currentGitBranch, isRepo } = useProjectGitStatus(
    hasGit ? project.path : null,
    {
      // A panel of a project in the background is not refreshed until
      // its project is shown again. Standalone chats have no Git.
      active: hasGit && isProjectActive,
      detail: "summary",
    },
  );
  const allModelOptions = useChatModelOptions(
    hostReady && isProjectActive,
    project,
  );
  const modelSelection = useMemo(
    () => resolveChatModelSelection(chat, allModelOptions),
    [allModelOptions, chat],
  );
  const { selectedModel, selectedModelOption, selectedProvider } =
    modelSelection;
  // The chat's draft, kept beyond this panel (chat/chat-drafts.ts): a
  // message that comes back after failing to send lands in it there.
  const { draft, setDraft } = useChatDraft(chat.id);
  const attachmentState = useChatAttachmentState(chat.id);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
  const [editValue, setEditValue] = useState("");
  const [transcriptWindowSize, setTranscriptWindowSize] = useState(
    INITIAL_TRANSCRIPT_WINDOW_SIZE,
  );
  const prependScrollSnapshotRef = useRef<{
    element: HTMLElement;
    scrollHeight: number;
    scrollTop: number;
  } | null>(null);
  const previousMessageCountRef = useRef(0);
  const restoredTranscriptWindowSizeRef = useRef(
    INITIAL_TRANSCRIPT_WINDOW_SIZE,
  );

  useEffect(() => {
    if (messagesLoaded || !hostReady) return;
    retryTranscript();
    const stopRetryOnResume = isProjectActive
      ? connectionSupervisor.onResume(retryTranscript)
      : undefined;
    return () => {
      transcriptLoad.current = null;
      stopRetryOnResume?.();
    };
  }, [hostReady, isProjectActive, messagesLoaded, retryTranscript]);

  const sessionChat = useChatSession({ chatId: chat.id, isActive });
  const stop = sessionChat.stop;
  const { messages: streamedMessages, status } = useLiveTranscript({
    chatId: chat.id,
    visible: isProjectActive,
  });
  // Unchanged messages and parts keep their identity across stream updates,
  // so only what the live turn changed is rendered or scanned again.
  const messages = useStableMessages(streamedMessages);
  const sessionFilesByMessage = useSessionFilesByMessage(messages);

  const addToolApprovalResponse = useCallback<ToolApprovalResponder>(
    (response) => respondToToolApproval(chat.id, response),
    [chat.id],
  );

  const latestAssistantMetadata = useMemo(
    () => getLatestAssistantMetadata(messages),
    [messages],
  );
  const latestAssistantContextMetadata =
    latestAssistantMetadata?.model === selectedModel
      ? latestAssistantMetadata
      : undefined;
  const contextWindow =
    latestAssistantContextMetadata?.contextWindow ??
    selectedModelOption?.contextWindow ??
    getModelContextWindow(selectedModel);
  const contextUsage = latestAssistantContextMetadata?.usage;
  const fallbackEstimatedTokens = useMemo(
    () => (contextUsage ? 0 : estimateStableMessages(messages)),
    [contextUsage, messages],
  );
  const contextUsedTokens =
    (contextUsage ? getUsageContextTokens(contextUsage) : undefined) ??
    fallbackEstimatedTokens;
  const delegatedTasks = useStore(
    chatQueues.views,
    (views) => views.get(chat.id)?.queue?.delegatedTasks,
  );
  const todoSummary = useMemo(
    () => getLatestChatTodoSummary(messages, delegatedTasks),
    [messages, delegatedTasks],
  );

  // Priced by provider and model (tokenlens).
  const modelId = `${selectedProvider}:${selectedModel}`;

  const isStreaming = status === "streaming";
  const isProcessing = status === "submitted" || status === "streaming";
  // Working from the moment a message is sent, not only once its turn's
  // stream opens: sending waits on the host's receipt and on the turn
  // starting there before this window follows it.
  const isSendingOrRunning = useIdeStore(
    (s) => Boolean(s.sendingChatIds[chat.id]) || isChatRunning(s, chat.id),
  );
  const isWorking = isProcessing || isSendingOrRunning;
  const claudeSessionId = chat.remoteConversationId?.trim() ?? "";
  const claudeSessionProjectPath =
    chat.remoteConversationProjectPath?.trim() ?? "";
  const canContinueInTerminal =
    hasPanels &&
    chat.provider === "anthropic" &&
    CLAUDE_SESSION_ID_PATTERN.test(claudeSessionId) &&
    Boolean(claudeSessionProjectPath);
  const handleContinueInTerminal = useCallback(() => {
    if (!canContinueInTerminal || isProcessing) {
      return;
    }

    setLocalError(null);
    void addProjectTerminal(project.id, {
      command: `claude --resume ${claudeSessionId}`,
      cwd: claudeSessionProjectPath,
      name: "Claude",
      strictCwd: true,
    }).catch((error) => {
      console.error("Failed to continue Claude session in terminal:", error);
      setLocalError(chatT("unableToContinueInTerminal"));
    });
  }, [
    addProjectTerminal,
    canContinueInTerminal,
    chatT,
    claudeSessionId,
    claudeSessionProjectPath,
    isProcessing,
    project.id,
    setLocalError,
  ]);
  const handleBranchError = useCallback(
    (message: string) => setLocalError(message),
    [setLocalError],
  );
  const continueChat = useMemo<ContinueChatPopoverContext>(
    () => ({
      chat,
      currentBranch: currentGitBranch,
      isProcessing,
      isRepo,
      onError: handleBranchError,
    }),
    [chat, currentGitBranch, handleBranchError, isProcessing, isRepo],
  );

  const { conversationContextRef, scrollConversationToBottom } =
    useChatAutoScroll({
      isActive,
      isProcessing,
      messages,
    });
  const transcriptWindow = useMemo(
    () => getTranscriptWindow(messages, transcriptWindowSize),
    [messages, transcriptWindowSize],
  );

  useEffect(() => {
    if (messages.length < previousMessageCountRef.current) {
      setTranscriptWindowSize(CHAT_TRANSCRIPT_WINDOW_SIZE);
    }
    previousMessageCountRef.current = messages.length;
  }, [messages.length]);

  // Mount the newest messages first so cold chat switches paint immediately,
  // then progressively hydrate the rest of the initial 40-message window across
  // animation frames in a concurrent transition while keeping scroll anchored.
  useEffect(() => {
    if (
      !isProjectActive ||
      messages.length <= transcriptWindowSize ||
      transcriptWindowSize >= CHAT_TRANSCRIPT_WINDOW_SIZE
    ) {
      return;
    }
    const frameId = window.requestAnimationFrame(() => {
      const element = conversationContextRef.current?.scrollRef.current;
      if (element) {
        prependScrollSnapshotRef.current = {
          element,
          scrollHeight: element.scrollHeight,
          scrollTop: element.scrollTop,
        };
      }
      startTransition(() => {
        setTranscriptWindowSize((current) =>
          current < CHAT_TRANSCRIPT_WINDOW_SIZE
            ? Math.min(
                CHAT_TRANSCRIPT_WINDOW_SIZE,
                current + TRANSCRIPT_HYDRATION_STEP,
              )
            : current,
        );
      });
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [
    conversationContextRef,
    isProjectActive,
    messages.length,
    transcriptWindowSize,
  ]);
  const handleLoadEarlierMessages = useCallback(async () => {
    const element = conversationContextRef.current?.scrollRef.current;
    prependScrollSnapshotRef.current = element
      ? {
          element,
          scrollHeight: element.scrollHeight,
          scrollTop: element.scrollTop,
        }
      : null;
    try {
      if (transcriptWindow.hiddenMessageCount === 0 && page?.before)
        await useIdeStore.getState().loadEarlierMessagesForChat(chat.id);
      setTranscriptWindowSize(
        (currentSize) => currentSize + CHAT_TRANSCRIPT_WINDOW_SIZE,
      );
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
    }
  }, [
    chat.id,
    conversationContextRef,
    page?.before,
    transcriptWindow.hiddenMessageCount,
    setLocalError,
  ]);

  useLayoutEffect(() => {
    if (restoredTranscriptWindowSizeRef.current === transcriptWindowSize) {
      return;
    }
    restoredTranscriptWindowSizeRef.current = transcriptWindowSize;

    const snapshot = prependScrollSnapshotRef.current;
    if (!snapshot) {
      return;
    }

    prependScrollSnapshotRef.current = null;
    snapshot.element.scrollTop =
      snapshot.scrollTop +
      Math.max(0, snapshot.element.scrollHeight - snapshot.scrollHeight);
  }, [transcriptWindowSize]);
  // Up and Down walk the prompts sent before (chat/chat-drafts.ts).
  const handlePromptKeyDown = useCallback<
    KeyboardEventHandler<HTMLTextAreaElement>
  >(
    (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      const textarea = event.currentTarget;
      const taken = chatDrafts.stepHistory(chat.id, event.key, {
        caretAtStart:
          textarea.selectionStart === 0 && textarea.selectionEnd === 0,
        history: promptHistoryOf(messages),
      });
      if (taken) event.preventDefault();
    },
    [chat.id, messages],
  );
  const handleActivateChat = useCallback(() => {
    if (!isActive) {
      onActivateChat?.();
    }
  }, [isActive, onActivateChat]);

  const handleSubmit = useCallback(
    async (prompt: PromptInputMessage) => {
      if (readOnly) return;
      handleActivateChat();

      // Sending retires the draft captured before attachment conversion.
      const result = await sendChatMessage(chat.id, prompt, {
        origin: "composer",
        draft,
      });
      if (result.status === "failed") throw new Error(result.error);
      if (result.status === "refused") throw new Error(result.message ?? "");

      scrollConversationToBottom();
    },
    [chat.id, draft, handleActivateChat, readOnly, scrollConversationToBottom],
  );

  const closeEditDialog = useCallback(() => {
    setEditTarget(null);
    setEditValue("");
  }, []);

  const handleEditChat = useCallback(() => {
    setEditTarget({ id: chat.id, name: chat.title });
    setEditValue(chat.title);
  }, [chat.id, chat.title]);

  const handleEditSubmit = useCallback(
    (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      const nextName = editValue.trim();
      if (!editTarget || !nextName) {
        return;
      }

      updateChat(editTarget.id, (current) => ({
        ...current,
        title: nextName,
      }));
      closeEditDialog();
    },
    [closeEditDialog, editTarget, editValue, updateChat],
  );

  useScheduleChatSeen(chat, isActive && isProjectActive);
  const scheduleForm = useSchedulesStore((s) => s.forms[chat.id]);

  const showChatHeader = messages.length > 0 || canCloseChat;
  // The reusable draft ID tracks only one chat; any empty chat is a draft.
  // Keep saved chats' actions available while their transcript is loading.
  const canShowChatMenu = messages.length > 0 || chat.messageCount > 0;

  return (
    <ChatImageViewer
      active={isProjectActive}
      messages={messages}
      projectPath={project.path}
    >
      <div
        id={panelDomId}
        className="flex h-full min-h-0 flex-col"
        onFocusCapture={handleActivateChat}
        onPointerDownCapture={handleActivateChat}
        style={CHAT_PANEL_BACKGROUND_STYLE}
      >
        {showChatHeader ? (
          <ChatPanelHeader
            canCloseChat={canCloseChat}
            canShowChatMenu={canShowChatMenu}
            chatPrompt={chat.chatPrompt}
            chatMenuOpen={chatMenuOpen}
            continueInTerminalDisabled={isProcessing}
            isTitleGenerating={isTitleGenerating}
            isPinned={chat.pinned}
            onTogglePinned={() => toggleChatPinned(chat.id)}
            onCloseChat={onCloseChat}
            onCloseOtherChats={onCloseOtherChats}
            onChatMenuOpenChange={setChatMenuOpen}
            onDeleteChat={() => deleteChat(chat.id)}
            onEditChat={handleEditChat}
            onContinueInTerminal={
              canContinueInTerminal ? handleContinueInTerminal : undefined
            }
            onHeaderPointerDown={onHeaderPointerDown}
            title={chat.title}
          />
        ) : null}

        <Conversation
          contextRef={conversationContextRef}
          id={conversationDomId}
          className="min-h-0 flex-1"
        >
          <ConversationContent
            id={conversationContentDomId}
            className={
              messages.length === 0
                ? "mx-auto flex min-h-full w-full max-w-[700px] flex-col px-0 pt-6"
                : "relative mx-auto block w-full max-w-[700px] px-0 pt-6"
            }
            style={{ paddingBottom: CHAT_CONTENT_BOTTOM_PADDING_PX }}
          >
            {chat.schedule ? <ScheduleNote schedule={chat.schedule} /> : null}
            {!messagesLoaded ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
                {transcriptLoadFailed ? (
                  <>
                    <p className="text-muted-foreground text-sm" role="status">
                      {chatT("historyLoadFailed")}
                    </p>
                    <Button
                      disabled={!hostReady}
                      onClick={retryTranscript}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      {chatT("retryHistoryLoad")}
                    </Button>
                  </>
                ) : (
                  <Spinner className="size-5 text-muted-foreground" />
                )}
              </div>
            ) : messages.length === 0 && isBotProject(project) ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
                <p className="max-w-full truncate font-medium text-lg">
                  {project.name}
                </p>
                <p className="text-muted-foreground text-sm">
                  {chatT("botFiles")}
                </p>
              </div>
            ) : messages.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center">
                <img
                  alt=""
                  className="size-16"
                  draggable={false}
                  src={dreamSvg}
                />
                {/* A chat is a conversation; building is a Project's. */}
                <p className="font-medium text-lg">
                  {isCollectionProject(project)
                    ? imagineT("emptyTitle")
                    : chatT(
                        isStandaloneChatProject(project)
                          ? "helpPrompt"
                          : "buildAnything",
                      )}
                </p>
              </div>
            ) : (
              <>
                {(transcriptWindow.hiddenMessageCount > 0 &&
                  transcriptWindowSize >= CHAT_TRANSCRIPT_WINDOW_SIZE) ||
                page?.before ? (
                  <div className="flex w-full justify-center pb-4">
                    <Button
                      onClick={handleLoadEarlierMessages}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {commonT("open")} {workspaceT("chatHistory")} (
                      {transcriptWindow.hiddenMessageCount +
                        Math.max(
                          0,
                          (page?.total ?? messages.length) - messages.length,
                        )}
                      )
                    </Button>
                  </div>
                ) : null}
                <ChatFileProject.Provider value={fileProject}>
                  {transcriptWindow.messages.map((message, index) => {
                    const messageIndex = transcriptWindow.startIndex + index;
                    const isLastMessage = messageIndex === messages.length - 1;

                    return (
                      <div
                        className="w-full pb-4"
                        key={message.id}
                        style={
                          isLastMessage ? undefined : CHAT_HISTORY_MESSAGE_STYLE
                        }
                      >
                        <SessionFilesProvider
                          files={sessionFilesByMessage.get(message.id)}
                        >
                          <ChatMessage
                            addToolApprovalResponse={addToolApprovalResponse}
                            continueChat={continueChat}
                            expandToolCalls={settings.expandToolCalls}
                            groupToolCalls={settings.groupToolCalls}
                            isLastMessage={isLastMessage}
                            isStreaming={isStreaming && isLastMessage}
                            message={message}
                            projectPath={project.path}
                            showReasoningSummaries={
                              settings.showReasoningSummaries
                            }
                          />
                        </SessionFilesProvider>
                      </div>
                    );
                  })}
                </ChatFileProject.Provider>
              </>
            )}
            {readOnly || (!messagesLoaded && !transcriptLoadFailed) ? null : (
              <ChatFileProject.Provider value={fileProject}>
                <ChatQueue
                  chatId={chat.id}
                  messages={messages}
                  modelSelection={modelSelection}
                  projectPath={project.path}
                />
              </ChatFileProject.Provider>
            )}
          </ConversationContent>
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 z-10"
            style={CHAT_CONVERSATION_TOP_FADE_STYLE}
          />
          {isStreaming ? null : (
            <div
              aria-hidden
              className="pointer-events-none absolute bottom-0 z-10"
              style={CHAT_CONVERSATION_BOTTOM_FADE_STYLE}
            />
          )}
          <ConversationScrollButton className="z-20" />
        </Conversation>

        {hostAway && !readOnly ? <HostAwayNotice away={hostAway} /> : null}

        {localError ? (
          <ChatErrorBanner
            error={localError}
            onDismiss={() => dismissChatError(chat.id)}
          />
        ) : null}

        {readOnly ? null : scheduleForm ? (
          <ScheduleForm
            chat={chat}
            isActive={isProjectActive && !hostAway}
            key={scheduleForm.scheduleId}
            modelSelection={modelSelection}
            project={project}
            scheduleId={scheduleForm.scheduleId}
          />
        ) : (
          <ChatComposer
            attachmentState={attachmentState}
            chatProvider={chat.provider}
            contextWindow={contextWindow}
            contextUsage={contextUsage}
            contextUsedTokens={contextUsedTokens}
            isActive={isProjectActive && messagesLoaded && !hostAway}
            isProcessing={isProcessing}
            isWorking={isWorking}
            modelId={modelId}
            modelSelection={modelSelection}
            onModelChange={(nextOption) => {
              updateChat(chat.id, (current) => ({
                ...current,
                model: nextOption.id,
                modelSpeed: "standard",
                provider: nextOption.provider,
                reasoningEffort: null,
                remoteConversationId: null,
                remoteConversationModel: null,
                remoteConversationModelSpeed: null,
                remoteConversationProjectPath: null,
              }));
            }}
            onModelSpeedChange={(modelSpeed) => {
              updateChat(chat.id, (current) => ({
                ...current,
                modelSpeed,
                remoteConversationId: null,
                remoteConversationModel: null,
                remoteConversationModelSpeed: null,
                remoteConversationProjectPath: null,
              }));
            }}
            onPermissionModeChange={(permissionMode) => {
              updateChat(chat.id, (current) => ({
                ...current,
                permissionMode,
              }));
            }}
            onPromptKeyDown={handlePromptKeyDown}
            onDraftChange={setDraft}
            onReasoningEffortChange={(reasoningEffort) => {
              updateChat(chat.id, (current) => ({
                ...current,
                reasoningEffort:
                  reasoningEffort === "medium" ? null : reasoningEffort,
              }));
            }}
            onSparklesPaletteChange={(sparklesPalette) => {
              updateChat(chat.id, (current) => ({
                ...current,
                sparklesPalette,
              }));
            }}
            onStop={() => {
              // The turn runs on the host: stop it there, then stop following.
              stopChatTurn(chat.id);
              void stop();
            }}
            onSubmit={handleSubmit}
            promptDomId={promptDomId}
            promptInputDomId={promptInputDomId}
            draft={draft}
            permissionMode={chat.permissionMode}
            projectPath={project.path}
            sparklesPalette={chat.sparklesPalette}
            sendActions={
              isBotProject(project) ? (
                <ScheduleButton
                  chatId={chat.id}
                  hasAttachments={attachmentState[0].length > 0}
                />
              ) : null
            }
            status={status}
            todoSummary={todoSummary}
            actionMenuItems={
              <RunSavedPromptSubmenu chatId={chat.id} projectId={project.id} />
            }
          />
        )}

        {hasPanels ? (
          <ProjectBranchFooter active={isProjectActive} project={project} />
        ) : null}
      </div>

      {editTarget !== null ? (
        <EditChatDialog
          editValue={editValue}
          onClose={closeEditDialog}
          onEditValueChange={setEditValue}
          onSubmit={handleEditSubmit}
          open={true}
        />
      ) : null}
    </ChatImageViewer>
  );
};
