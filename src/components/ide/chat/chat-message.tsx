import { isHtmlRenderPart } from "@dream/protocol/html-render.js";
import type { UIMessage } from "ai";
import { useTranslations } from "next-intl";
import { memo, type ReactNode, useRef } from "react";
import { Message, MessageContent } from "@/components/ai-elements/message";
import {
  Source,
  Sources,
  SourcesContent,
  SourcesTrigger,
} from "@/components/ai-elements/sources";
import { AssistantMessagePart } from "../assistant-message";
import { ImageCall } from "../assistant-message/image-call";
import { ChipAnimateProvider } from "../assistant-message/shared";
import {
  getChipToolKind,
  getToolKind,
  isChipToolPart,
  isRedundantDirectWebToolSearchPart,
  type ToolLikePart,
} from "../assistant-message-tools";
import { CollapsibleUserMessage } from "./collapsible-user-message";
import {
  ContextCompactionMessage,
  getContextCompactionState,
} from "./context-compaction";
import type { ContinueChatPopoverContext } from "./continue-chat-popover";
import { FileCards } from "./file-cards";
import { HtmlRenderFrame } from "./html-render-frame";
import { UserMessageContent } from "./message-content";
import { MessageHoverFooter } from "./message-footer";
import { reuseIfSameItems } from "./stable-messages";
import { isTodoListPart } from "./todo-list";
import {
  getMessagePartKey,
  type ToolApprovalResponder,
  ToolCallGroup,
  ToolChipRow,
} from "./tool-call-groups";

export type EditTarget = {
  id: string;
  name: string;
};

export { CHAT_STREAM_UPDATE_THROTTLE_MS } from "./chat-constants";

export const CHAT_CONTENT_BOTTOM_PADDING_PX = 88;

export const scrollElementToChatBottom = (element: HTMLElement) => {
  const targetScrollTop = element.scrollHeight - 1 - element.clientHeight;
  element.scrollTop = Math.max(targetScrollTop, 0);
};

export { PromptAttachments } from "./message-content";
export {
  addMetadataToMessage,
  type ChatMessageMetadata,
} from "./message-footer";
export type { ToolApprovalResponder } from "./tool-call-groups";

type ToolChipItem = {
  index: number;
  part: UIMessage["parts"][number];
};

type ToolChipRenderContext = {
  addToolApprovalResponse: ToolApprovalResponder;
  commandParts: readonly (UIMessage["parts"][number] | null)[];
  expandToolCalls: boolean;
  messageId: string;
  projectPath: string;
};

type ChatMessageProps = {
  addToolApprovalResponse: ToolApprovalResponder;
  continueChat: ContinueChatPopoverContext;
  expandToolCalls: boolean;
  groupToolCalls: boolean;
  isLastMessage: boolean;
  isStreaming: boolean;
  message: UIMessage;
  projectPath: string;
  showReasoningSummaries: boolean;
};

export const ChatMessage = memo(
  ({
    addToolApprovalResponse,
    continueChat,
    expandToolCalls,
    groupToolCalls,
    isLastMessage,
    isStreaming,
    message,
    projectPath,
    showReasoningSummaries,
  }: ChatMessageProps) => {
    const uiT = useTranslations("ui");
    const commandPartsRef = useRef<(UIMessage["parts"][number] | null)[]>(null);

    if (message.role === "user") {
      return (
        <Message className="relative" from="user">
          <MessageContent>
            <CollapsibleUserMessage>
              <UserMessageContent message={message} projectPath={projectPath} />
            </CollapsibleUserMessage>
          </MessageContent>
          <MessageHoverFooter continueChat={continueChat} message={message} />
        </Message>
      );
    }

    const sourceParts = message.parts.filter(
      (part) => part.type === "source-url" || part.type === "source-document",
    );
    const nonSourceParts = message.parts.filter(
      (part) => part.type !== "source-url" && part.type !== "source-document",
    );

    const isActivelyStreaming = isStreaming && isLastMessage;
    // Write chips read command output for their diff; this view changes
    // only when a command part does, not with every streamed chunk.
    const commandParts = reuseIfSameItems(
      commandPartsRef.current,
      nonSourceParts.map((part) =>
        getChipToolKind(part) === "command" ? part : null,
      ),
    );
    commandPartsRef.current = commandParts;

    return (
      <ChipAnimateProvider value={isActivelyStreaming}>
        <Message className="relative" from={message.role}>
          {sourceParts.length > 0 ? (
            <Sources>
              <SourcesTrigger count={sourceParts.length} />
              <SourcesContent>
                {sourceParts.map((part) => {
                  if (part.type === "source-url") {
                    return (
                      <Source
                        href={part.url}
                        key={`${message.id}-source-url-${part.url}`}
                        title={part.url}
                      />
                    );
                  }
                  if (part.type === "source-document") {
                    const title =
                      part.title ?? part.filename ?? uiT("document");
                    return (
                      <Source
                        key={`${message.id}-source-document-${title}`}
                        title={title}
                      />
                    );
                  }
                  return null;
                })}
              </SourcesContent>
            </Sources>
          ) : null}
          <MessageContent className="w-full gap-3">
            {(() => {
              const elements: ReactNode[] = [];
              const toolChipContext: ToolChipRenderContext = {
                addToolApprovalResponse,
                commandParts,
                expandToolCalls,
                messageId: message.id,
                projectPath,
              };
              let chipGroup: ToolChipItem[] = [];

              const flushChipGroup = () => {
                if (chipGroup.length === 0) return;
                const group = chipGroup;
                elements.push(
                  groupToolCalls ? (
                    <ToolCallGroup
                      context={toolChipContext}
                      group={group}
                      key={`chip-group-${group[0].index}`}
                    />
                  ) : (
                    <ToolChipRow
                      context={toolChipContext}
                      group={group}
                      key={`chip-group-${group[0].index}`}
                    />
                  ),
                );
                chipGroup = [];
              };

              const isPartDone = (part: (typeof nonSourceParts)[number]) =>
                "state" in part && part.state === "done";

              const isInvisiblePart = (
                part: (typeof nonSourceParts)[number],
                partIndex: number,
              ) => {
                if (isTodoListPart(part)) return true;
                if (isRedundantDirectWebToolSearchPart(part)) return true;
                if (part.type === "step-start") return true;
                if (
                  part.type === "reasoning" &&
                  "text" in part &&
                  typeof part.text === "string" &&
                  part.text.trim().length === 0 &&
                  !(
                    isStreaming &&
                    isLastMessage &&
                    partIndex === nonSourceParts.length - 1 &&
                    !isPartDone(part)
                  )
                )
                  return true;
                if (
                  part.type === "text" &&
                  "text" in part &&
                  typeof part.text === "string" &&
                  part.text.trim().length === 0
                )
                  return true;
                return false;
              };

              for (let i = 0; i < nonSourceParts.length; i++) {
                const part = nonSourceParts[i];
                if (isInvisiblePart(part, i)) {
                } else if (
                  message.role === "assistant" &&
                  part.type === "dynamic-tool" &&
                  isHtmlRenderPart(part)
                ) {
                  flushChipGroup();
                  elements.push(
                    <HtmlRenderFrame
                      key={`html-${message.id}-${part.toolCallId}`}
                      chatId={continueChat.chat.id}
                      part={part}
                      streaming={isActivelyStreaming}
                    />,
                  );
                } else if (getToolKind(part) === "image") {
                  // Never folded into a group: the image is the answer.
                  flushChipGroup();
                  elements.push(
                    <ImageCall
                      key={getMessagePartKey(
                        message.id,
                        part as Record<string, unknown>,
                        i,
                      )}
                      onToolApproval={addToolApprovalResponse}
                      part={part as ToolLikePart}
                      projectPath={projectPath}
                      streaming={isActivelyStreaming}
                    />,
                  );
                } else if (isChipToolPart(part)) {
                  chipGroup.push({ part, index: i });
                } else {
                  flushChipGroup();
                  const contextCompactionState =
                    getContextCompactionState(part);
                  const isLastPart = i === nonSourceParts.length - 1;
                  const isPartStreaming =
                    isStreaming &&
                    isLastMessage &&
                    isLastPart &&
                    !isPartDone(part);
                  elements.push(
                    contextCompactionState ? (
                      <ContextCompactionMessage
                        key={getMessagePartKey(
                          message.id,
                          part as Record<string, unknown>,
                          i,
                        )}
                        state={contextCompactionState}
                      />
                    ) : (
                      <AssistantMessagePart
                        key={getMessagePartKey(
                          message.id,
                          part as Record<string, unknown>,
                          i,
                        )}
                        isStreaming={isPartStreaming}
                        onToolApproval={addToolApprovalResponse}
                        part={part}
                        projectPath={projectPath}
                        showReasoningSummaries={showReasoningSummaries}
                      />
                    ),
                  );
                }
              }

              flushChipGroup();
              return elements;
            })()}
            <FileCards
              chatId={continueChat.chat.id}
              isRunning={isActivelyStreaming}
              message={message}
              projectPath={projectPath}
            />
          </MessageContent>
          <MessageHoverFooter
            checkpoint={{
              chatId: continueChat.chat.id,
              isProcessing: continueChat.isProcessing,
              projectId: continueChat.chat.projectId,
              projectPath,
            }}
            continueChat={continueChat}
            isRunning={isActivelyStreaming}
            message={message}
          />
        </Message>
      </ChipAnimateProvider>
    );
  },
  (prev: ChatMessageProps, next: ChatMessageProps) =>
    prev.message === next.message &&
    prev.continueChat === next.continueChat &&
    prev.expandToolCalls === next.expandToolCalls &&
    prev.groupToolCalls === next.groupToolCalls &&
    prev.isLastMessage === next.isLastMessage &&
    prev.isStreaming === next.isStreaming &&
    prev.projectPath === next.projectPath &&
    prev.showReasoningSummaries === next.showReasoningSummaries &&
    prev.addToolApprovalResponse === next.addToolApprovalResponse,
);

ChatMessage.displayName = "ChatMessage";
