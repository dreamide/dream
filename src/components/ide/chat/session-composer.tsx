import type { LanguageModelUsage, UIMessage } from "ai";
import { useMemo } from "react";
import { useStore } from "zustand";
import { getUsageReasoningTokens } from "@/lib/ai-usage";
import { getModelContextWindow } from "@/lib/models";
import type { ChatConfig } from "@/types/ide";
import type { ChatMessageMetadata } from "../chat";
import { chatQueues, useIdeStore } from "../ide-store";
import { ChatComposer, type ChatComposerProps } from "./chat-composer";
import { estimateStableMessages } from "./message-token-estimate";
import { getLatestChatTodoSummary } from "./todo-list";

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

/** Chat and image edits share the chat's agent and context, with separate drafts. */
export function SessionComposer({
  chat,
  messages,
  modelSelection,
  ...props
}: {
  chat: ChatConfig;
  messages: UIMessage[];
} & Pick<
  ChatComposerProps,
  | "attachmentState"
  | "draft"
  | "isActive"
  | "isProcessing"
  | "isWorking"
  | "modelSelection"
  | "onPromptKeyDown"
  | "onDraftChange"
  | "onStop"
  | "onSubmit"
  | "projectPath"
  | "promptDomId"
  | "promptInputDomId"
  | "status"
  | "actionMenuItems"
  | "editInput"
>) {
  const updateChat = useIdeStore((s) => s.updateChat);
  const { selectedModel, selectedModelOption, selectedProvider } =
    modelSelection;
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

  return (
    <ChatComposer
      {...props}
      chatProvider={chat.provider}
      contextWindow={contextWindow}
      contextUsage={contextUsage}
      contextUsedTokens={contextUsedTokens}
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
      permissionMode={chat.permissionMode}
      sparklesPalette={chat.sparklesPalette}
      todoSummary={todoSummary}
    />
  );
}
