import {
  Archive,
  Ellipsis,
  FilePenLine,
  FileText,
  Pin,
  PinOff,
  SquareTerminal,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useState,
} from "react";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export interface ChatPanelHeaderProps {
  chatPrompt?: string;
  canShowChatMenu: boolean;
  canCloseChat?: boolean;
  chatMenuOpen: boolean;
  continueInTerminalDisabled?: boolean;
  isTitleGenerating?: boolean;
  isPinned: boolean;
  onTogglePinned: () => void;
  onCloseChat?: () => void;
  onCloseOtherChats?: () => void;
  onChatMenuOpenChange: (open: boolean) => void;
  /** Absent when the chat cannot be deleted on its own (task chats). */
  onDeleteChat?: () => void;
  /** Absent when the chat cannot be renamed. */
  onEditChat?: () => void;
  onContinueInTerminal?: () => void;
  onHeaderPointerDown?: (event: ReactPointerEvent<HTMLDivElement>) => void;
  leading?: ReactNode;
  title: string;
  trailing?: ReactNode;
}

export const ChatPanelHeader = ({
  chatPrompt,
  canShowChatMenu,
  canCloseChat = false,
  chatMenuOpen,
  continueInTerminalDisabled = false,
  isTitleGenerating = false,
  isPinned,
  leading,
  onTogglePinned,
  onCloseChat,
  onCloseOtherChats,
  onChatMenuOpenChange,
  onDeleteChat,
  onEditChat,
  onContinueInTerminal,
  onHeaderPointerDown,
  title,
  trailing,
}: ChatPanelHeaderProps) => {
  const [promptOpen, setPromptOpen] = useState(false);
  const chatT = useTranslations("chat");
  const commonT = useTranslations("common");
  const projectsT = useTranslations("projects");
  const isShowingGeneratedTitlePlaceholder =
    isTitleGenerating && title.trim().toLowerCase() === "new chat";
  const titleText = isShowingGeneratedTitlePlaceholder ? "" : title;

  const hasSideActions = Boolean(leading || trailing);
  const centerContent = (
    <>
      <div className="min-w-0 flex-1">
        <div className="flex min-h-6 min-w-0 items-center gap-2">
          {isShowingGeneratedTitlePlaceholder ? (
            <span
              aria-live="polite"
              className="block h-6 min-w-0 flex-1 truncate font-medium text-sm leading-5"
            >
              <Shimmer as="span" duration={1.5}>
                {chatT("generatingTitle")}
              </Shimmer>
            </span>
          ) : titleText ? (
            onEditChat ? (
              <button
                className="block h-6 min-w-0 flex-1 truncate border-b border-transparent p-0 text-left font-medium text-sm leading-5"
                data-chat-header-drag-handle="true"
                onDoubleClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onEditChat();
                }}
                title={chatT("doubleClickToRename")}
                type="button"
              >
                {titleText}
              </button>
            ) : (
              <span
                className="block h-6 min-w-0 flex-1 truncate border-b border-transparent p-0 text-left font-medium text-sm leading-5"
                data-chat-header-drag-handle="true"
              >
                {titleText}
              </span>
            )
          ) : null}
        </div>
      </div>

      {canShowChatMenu || canCloseChat ? (
        <div
          className="flex shrink-0 cursor-default items-center gap-1"
          onPointerDown={(event) => event.stopPropagation()}
        >
          {canShowChatMenu ? (
            <DropdownMenu
              onOpenChange={onChatMenuOpenChange}
              open={chatMenuOpen}
            >
              <DropdownMenuTrigger
                render={
                  <Button
                    aria-label={chatT("chatActions", { title })}
                    className="h-8 w-8 p-0"
                    size="icon-sm"
                    type="button"
                    variant="ghost"
                  />
                }
              >
                <Ellipsis className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {chatPrompt !== undefined && (
                  <DropdownMenuItem onClick={() => setPromptOpen(true)}>
                    <FileText className="size-4" />
                    {chatT("chatPrompt")}
                  </DropdownMenuItem>
                )}
                {onContinueInTerminal ? (
                  <DropdownMenuItem
                    disabled={continueInTerminalDisabled}
                    onClick={onContinueInTerminal}
                  >
                    <SquareTerminal className="size-4" />
                    {chatT("continueInTerminal")}
                  </DropdownMenuItem>
                ) : null}
                {onEditChat ? (
                  <DropdownMenuItem onClick={onEditChat}>
                    <FilePenLine className="size-4" />
                    {commonT("edit")}
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onClick={onTogglePinned}>
                  {isPinned ? (
                    <PinOff className="size-4" />
                  ) : (
                    <Pin className="size-4" />
                  )}
                  {projectsT(isPinned ? "unpinChat" : "pinChat")}
                </DropdownMenuItem>
                {onDeleteChat ? (
                  <DropdownMenuItem onClick={onDeleteChat}>
                    <Archive className="size-4" />
                    {commonT("archive")}
                  </DropdownMenuItem>
                ) : null}
                {canCloseChat && onCloseOtherChats ? (
                  <DropdownMenuItem onClick={onCloseOtherChats}>
                    <X className="size-4" />
                    {chatT("closeOtherChats")}
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          {canCloseChat ? (
            <Button
              aria-label={chatT("closeNamedChat", { title })}
              className="h-8 w-8 p-0"
              onClick={onCloseChat}
              size="icon-sm"
              title={chatT("closeChat")}
              type="button"
              variant="ghost"
            >
              <X className="size-4" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );

  return (
    <div className="@container shrink-0 px-2 py-2">
      {promptOpen && (
        <Dialog open onOpenChange={setPromptOpen}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{chatT("chatPrompt")}</DialogTitle>
            </DialogHeader>
            <p className="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words text-sm">
              {chatPrompt || chatT("blankPrompt")}
            </p>
          </DialogContent>
        </Dialog>
      )}
      {hasSideActions ? (
        <div className="flex min-h-8 w-full items-center gap-2 @min-[960px]:grid @min-[960px]:grid-cols-[minmax(0,1fr)_minmax(0,700px)_minmax(0,1fr)]">
          <div className="flex max-w-[35%] min-w-0 shrink-0 items-center justify-start empty:hidden @min-[960px]:max-w-none @min-[960px]:empty:block">
            {leading}
          </div>
          <div
            className={`flex min-h-8 min-w-0 flex-1 items-center justify-between gap-3${onHeaderPointerDown ? " cursor-grab active:cursor-grabbing" : ""}`}
            onPointerDown={onHeaderPointerDown}
          >
            {centerContent}
          </div>
          <div className="flex max-w-[35%] min-w-0 shrink-0 items-center justify-end empty:hidden @min-[960px]:max-w-none @min-[960px]:empty:block">
            {trailing}
          </div>
        </div>
      ) : (
        <div
          className={`mx-auto flex min-h-8 w-full max-w-[700px] items-center justify-between gap-3${onHeaderPointerDown ? " cursor-grab active:cursor-grabbing" : ""}`}
          onPointerDown={onHeaderPointerDown}
        >
          {centerContent}
        </div>
      )}
    </div>
  );
};
