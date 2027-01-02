import type { ChatStatus, LanguageModelUsage } from "ai";
import { Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type KeyboardEventHandler,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Context,
  ContextCacheUsage,
  ContextContent,
  ContextContentBody,
  ContextContentHeader,
  ContextInputUsage,
  ContextOutputUsage,
  ContextReasoningUsage,
  ContextTrigger,
} from "@/components/ai-elements/context";
import {
  type PromptAttachmentState,
  PromptInput,
  PromptInputBody,
  type PromptInputMessage,
  type PromptInputProps,
  PromptInputSubmit,
  PromptInputTextarea,
  usePromptInputAttachments,
} from "@/components/ai-elements/prompt-input";
import { PermissionSelector } from "@/components/ide/chat/permission-selector";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import Sparkles from "@/components/ui/sparkles";
import { getDesktopApi } from "@/lib/electron";
import {
  createAccentSparklesPalette,
  type SparklesPaletteName,
} from "@/lib/sparkles-palettes";
import { useUiStore } from "@/lib/ui-store";
import { cn } from "@/lib/utils";
import type {
  AiProvider,
  ChatPermissionMode,
  ModelSpeed,
  ReasoningEffort,
} from "@/types/ide";
import { PromptAttachments } from "../chat";
import { useIdeStore } from "../ide-store";
import { ProviderIcon } from "../provider-presentation";
import {
  COMPOSER_INPUT_CLASS_NAME,
  COMPOSER_SUBMIT_CLASS_NAME,
} from "./chat-constants";
import { appendDraftText } from "./chat-drafts";
import {
  type ChatModelSelection,
  type ChatPanelModelOption,
  findModelOption,
  getModelSelectionControls,
} from "./chat-model-selection";
import { ComposerActionMenu } from "./composer-action-menu";
import type { ComposerDraft } from "./composer-draft";
import {
  ComposerMentionMenu,
  ComposerMentionOverlay,
  useComposerMentions,
} from "./composer-mentions";
import type { ChatTodoSummary } from "./todo-list";
import { TodoListPopover } from "./todo-list-popover";
import { UsageLimitsPopover } from "./usage-limits-popover";

export type { ChatPanelModelOption } from "./chat-model-selection";

const ChatComposerSubmitButton = ({
  editInput,
  isActive,
  isProcessing,
  isProviderInstalled,
  onStop,
  promptText,
  selectedModel,
  selectedReferenceCount,
  status,
}: {
  editInput?: ChatComposerProps["editInput"];
  isActive: boolean;
  isProcessing: boolean;
  isProviderInstalled: boolean;
  onStop: () => void;
  promptText: string;
  selectedModel: string;
  selectedReferenceCount: number;
  status: ChatStatus;
}) => {
  const attachments = usePromptInputAttachments();
  const hasPromptContent =
    promptText.trim() !== "" ||
    (!editInput &&
      (selectedReferenceCount > 0 || attachments.files.length > 0));
  const label =
    hasPromptContent || !isProcessing ? editInput?.submitLabel : undefined;

  return (
    <PromptInputSubmit
      {...(label ? { "aria-label": label, title: label } : {})}
      className={COMPOSER_SUBMIT_CLASS_NAME}
      disabled={
        !isActive ||
        editInput?.sending ||
        (!isProcessing &&
          (!isProviderInstalled || selectedModel === "" || !hasPromptContent))
      }
      onStop={onStop}
      status={hasPromptContent && isProcessing ? "ready" : status}
    />
  );
};

export interface ChatComposerProps {
  /** An edit requires instructions and keeps its attachments until accepted. */
  editInput?: {
    ref: RefObject<HTMLTextAreaElement | null>;
    placeholder: string;
    submitLabel: string;
    sending: boolean;
  };
  attachmentState?: PromptAttachmentState;
  /**
   * When a submit lets go of the attachments: at once, or when `onSubmit`
   * succeeds. An edit defaults to the latter.
   */
  clearOnSubmit?: PromptInputProps["clearOnSubmit"];
  /** The chat's saved provider; wins a tie between same-id models. */
  chatProvider: AiProvider;
  className?: string;
  contextWindow: number;
  contextUsage?: LanguageModelUsage;
  contextUsedTokens: number;
  hideUsageAndContext?: boolean;

  isActive: boolean;
  isProcessing: boolean;
  /**
   * The chat is working, from the moment a message is sent: the sparkles
   * show it. Defaults to `isProcessing`, which waits for the turn's stream.
   */
  isWorking?: boolean;
  modelId: string;
  /** The model, effort and speed the pickers show, and what they offer. */
  modelSelection: ChatModelSelection;
  /** Extra controls beside the stash delete button. */
  footerActions?: ReactNode;
  onDelete?: () => void;
  onModelChange: (option: ChatPanelModelOption) => void;
  onModelSpeedChange: (speed: ModelSpeed) => void;
  onPermissionModeChange: (mode: ChatPermissionMode) => void;
  /** Keys the draft leaves alone (Enter to send, prompt history). */
  onPromptKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  /**
   * The draft changed: its text and the references picked into it, which
   * belong together (chat-drafts.ts).
   */
  onDraftChange: (draft: ComposerDraft) => void;
  onReasoningEffortChange: (effort: ReasoningEffort) => void;
  onSparklesPaletteChange?: (palette: SparklesPaletteName) => void;
  onStop?: () => void;
  onSubmit: (prompt: PromptInputMessage) => void | Promise<void>;
  promptDomId: string;
  promptInputDomId: string;
  /** The draft being written: the caller's, so it outlives this composer. */
  draft: ComposerDraft;
  permissionMode: ChatPermissionMode;
  projectPath: string;
  sparklesPalette: SparklesPaletteName;
  status: ChatStatus;
  todoSummary: ChatTodoSummary;
  /** Extra items for the + menu, after "Add photos & files". */
  actionMenuItems?: ReactNode;
}

const noop = () => {};

export const ChatComposer = ({
  editInput,
  attachmentState,
  chatProvider,
  className,
  clearOnSubmit,
  contextWindow,
  contextUsage,
  contextUsedTokens,
  hideUsageAndContext = false,

  isActive,
  isProcessing,
  isWorking = isProcessing,
  modelId,
  modelSelection,
  footerActions,
  onDelete,
  onModelChange,
  onModelSpeedChange,
  onPermissionModeChange,
  onPromptKeyDown,
  onDraftChange,
  onReasoningEffortChange,
  onSparklesPaletteChange = noop,
  onStop = noop,
  onSubmit,
  promptDomId,
  promptInputDomId,
  draft: value,
  permissionMode,
  projectPath,
  sparklesPalette,
  status,
  todoSummary,
  actionMenuItems,
}: ChatComposerProps) => {
  const chatT = useTranslations("chat");
  const modelT = useTranslations("models");
  const settingsT = useTranslations("settings");
  const internalRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = editInput?.ref ?? internalRef;
  const insertPromptText = useCallback(
    (text: string) => {
      onDraftChange({ ...value, text: appendDraftText(value.text, text) });
    },
    [onDraftChange, value],
  );
  const todoPanelId = useId();
  const [isTodoPanelOpen, setIsTodoPanelOpen] = useState(false);

  const { selectedProvider } = modelSelection;
  const {
    clearToken,
    draft,
    edit,
    handleCaretMove,
    handlePromptChange,
    handlePromptKeyDown,
    menu,
    view,
  } = useComposerMentions({
    draft: value,
    onDraftChange,
    onPromptKeyDown,
    projectPath,
    provider: selectedProvider,
    textareaRef,
  });

  const accentColor = useUiStore((s) => s.accentColor);
  const accentSparklesPalette = useMemo(
    () => createAccentSparklesPalette(accentColor),
    [accentColor],
  );
  const resolvedSparklesPalette =
    sparklesPalette === "accent" ? accentSparklesPalette : sparklesPalette;

  useEffect(() => {
    if (todoSummary.totalCount === 0) {
      setIsTodoPanelOpen(false);
    }
  }, [todoSummary.totalCount]);

  const { allModelOptions, selectedModelOption } = modelSelection;
  const handleComposerSubmit = useCallback(
    async (prompt: PromptInputMessage) => {
      // The draft is the owner's to empty: an edit worked out from the draft
      // as it was would hand the sent text back. Only the token at the caret,
      // which is this composer's, closes here, and before the send: one opened
      // while it is under way belongs to the next message.
      clearToken();
      await onSubmit({ ...prompt, references: draft.references });
    },
    [clearToken, draft.references, onSubmit],
  );

  const controls = getModelSelectionControls(modelSelection);

  return (
    <div id={promptDomId} className={cn("shrink-0 px-2 pb-2", className)}>
      <div className="@container/chat-composer mx-auto w-full max-w-[700px]">
        {menu ? (
          <ComposerMentionMenu className="mb-2" menu={menu} onEdit={edit} />
        ) : null}
        <div className="relative z-10">
          <Sparkles
            cyclePalette={sparklesPalette}
            cycleOnClick={isWorking && isActive}
            density={70}
            disabled={!isWorking || !isActive}
            height={30}
            onPaletteChange={onSparklesPaletteChange}
            palette={resolvedSparklesPalette}
            sway={0}
            speed={2}
          >
            <div className="overflow-hidden rounded-lg border border-surface-300 bg-surface-50 shadow-md dark:border-surface-700 dark:bg-surface-900">
              {selectedModelOption?.unavailable && (
                <p
                  className="px-3 py-2 text-xs text-muted-foreground"
                  role="status"
                >
                  {chatT("remoteModelUnavailable", {
                    model: selectedModelOption.label,
                  })}
                </p>
              )}
              <PromptInput
                attachmentState={attachmentState}
                clearOnSubmit={
                  clearOnSubmit ?? (editInput ? "after-success" : "immediate")
                }
                id={promptInputDomId}
                className={cn(
                  "relative z-10 -mx-px -mt-px w-[calc(100%+2px)]",
                  COMPOSER_INPUT_CLASS_NAME,
                )}
                onSubmit={handleComposerSubmit}
                onSubmitCapture={(event) => {
                  // Enter can submit even with a disabled send button. Keep
                  // the draft and attachments until a usable model is picked.
                  if (!selectedModelOption?.unavailable) return;
                  event.preventDefault();
                  event.stopPropagation();
                }}
              >
                <PromptInputBody>
                  <PromptAttachments />
                  <ComposerActionMenu
                    onInsert={insertPromptText}
                    textareaRef={textareaRef}
                  >
                    {actionMenuItems}
                  </ComposerActionMenu>
                  <div className="relative min-w-0 flex-1">
                    {view.hasMentions ? (
                      <ComposerMentionOverlay segments={view.segments} />
                    ) : null}
                    <PromptInputTextarea
                      className={cn(
                        "relative min-h-0 border-none bg-transparent px-3 py-2 shadow-none caret-foreground focus-visible:ring-0 selection:bg-foreground/20 selection:text-foreground",
                        view.hasMentions &&
                          "text-transparent placeholder:text-muted-foreground selection:text-transparent",
                      )}
                      disabled={!isActive}
                      onChange={handlePromptChange}
                      onClick={handleCaretMove}
                      onKeyDown={handlePromptKeyDown}
                      onSelect={handleCaretMove}
                      {...(editInput
                        ? {
                            name: "image-edit",
                            "aria-label": editInput.placeholder,
                          }
                        : {})}
                      placeholder={
                        editInput?.placeholder ?? chatT("askAnything")
                      }
                      ref={textareaRef}
                      rows={1}
                      value={value.text}
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-1 pr-2">
                    <TodoListPopover
                      isOpen={isTodoPanelOpen}
                      onOpenChange={setIsTodoPanelOpen}
                      panelId={todoPanelId}
                      summary={todoSummary}
                    />
                    <ChatComposerSubmitButton
                      editInput={editInput}
                      isActive={isActive}
                      isProcessing={isProcessing}
                      isProviderInstalled={
                        !!selectedModelOption?.installed &&
                        !selectedModelOption.unavailable
                      }
                      onStop={onStop}
                      promptText={value.text}
                      selectedModel={modelSelection.selectedModel}
                      selectedReferenceCount={draft.references.length}
                      status={status}
                    />
                  </div>
                </PromptInputBody>
              </PromptInput>

              <div className="flex items-center px-2 py-1.5">
                <Select
                  onOpenChange={(open) => {
                    if (!open || !getDesktopApi()?.externalOrigin) return;
                    for (const provider of new Set(
                      allModelOptions.map((option) => option.provider),
                    ))
                      void useIdeStore
                        .getState()
                        .refreshProviderModels({ provider });
                  }}
                  onValueChange={(value) => {
                    if (typeof value !== "string") return;
                    const nextOption = findModelOption(
                      allModelOptions,
                      value,
                      chatProvider,
                    );
                    if (nextOption) {
                      onModelChange(nextOption);
                    }
                  }}
                  value={controls.modelValue}
                >
                  <SelectTrigger
                    className="h-7 w-auto max-w-[260px] gap-1 border-none bg-transparent px-2 text-xs font-medium text-muted-foreground shadow-none hover:bg-accent hover:text-foreground data-[popup-open]:bg-transparent dark:bg-transparent dark:hover:bg-surface-900 dark:data-[popup-open]:bg-transparent"
                    disabled={allModelOptions.length === 0}
                    showChevron={false}
                  >
                    <SelectValue placeholder={chatT("model")}>
                      <span className="flex items-center gap-1.5">
                        <ProviderIcon
                          branded
                          className="size-3.5 shrink-0 text-muted-foreground"
                          provider={selectedProvider}
                        />
                        <span className="truncate">{controls.modelLabel}</span>
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectContent
                    alignItemWithTrigger={false}
                    className="text-xs"
                    side="top"
                  >
                    <SelectGroup>
                      <SelectLabel>{chatT("model")}</SelectLabel>
                      {allModelOptions.map((option) => (
                        <SelectItem
                          className="text-xs"
                          disabled={option.unavailable}
                          key={`${option.provider}:${option.id}`}
                          value={option.id}
                        >
                          <span className="flex items-center gap-1.5">
                            <ProviderIcon
                              branded
                              className="size-3.5 shrink-0 text-muted-foreground"
                              provider={option.provider}
                            />
                            <span className="truncate">{option.label}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>

                {controls.reasoningEfforts.length > 0 ? (
                  <Select
                    onValueChange={(value) =>
                      onReasoningEffortChange(value as ReasoningEffort)
                    }
                    value={controls.reasoningEffort}
                  >
                    <SelectTrigger
                      className="h-7 w-auto gap-1 border-none bg-transparent px-2 text-xs font-medium text-muted-foreground shadow-none hover:bg-accent hover:text-foreground data-[popup-open]:bg-transparent dark:bg-transparent dark:hover:bg-surface-900 dark:data-[popup-open]:bg-transparent"
                      showChevron={false}
                    >
                      <span className="truncate">
                        {modelT(controls.reasoningEffort)}
                      </span>
                    </SelectTrigger>
                    <SelectContent className="text-xs" side="top">
                      <SelectGroup>
                        <SelectLabel>{settingsT("effort")}</SelectLabel>
                        {controls.reasoningEfforts.map((value) => (
                          <SelectItem
                            className="text-xs"
                            key={value}
                            value={value}
                          >
                            {modelT(value)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                ) : null}

                {controls.speeds.length > 0 ? (
                  <Select
                    onValueChange={(value) =>
                      onModelSpeedChange(value as ModelSpeed)
                    }
                    value={modelSelection.selectedModelSpeed}
                  >
                    <SelectTrigger
                      className="h-7 w-auto gap-1 border-none bg-transparent px-2 text-xs font-medium text-muted-foreground shadow-none hover:bg-accent hover:text-foreground data-[popup-open]:bg-transparent dark:bg-transparent dark:hover:bg-surface-900 dark:data-[popup-open]:bg-transparent"
                      showChevron={false}
                    >
                      <span className="truncate">
                        {modelT(modelSelection.selectedModelSpeed)}
                      </span>
                    </SelectTrigger>
                    <SelectContent className="text-xs" side="top">
                      <SelectGroup>
                        <SelectLabel>{settingsT("speed")}</SelectLabel>
                        {controls.speeds.map((value) => (
                          <SelectItem
                            className="text-xs"
                            key={value}
                            value={value}
                          >
                            {modelT(value)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                ) : null}

                <PermissionSelector
                  value={permissionMode}
                  onChange={onPermissionModeChange}
                />

                {hideUsageAndContext ? (
                  onDelete || footerActions ? (
                    <div className="ml-auto flex items-center gap-2">
                      {footerActions}
                      {onDelete ? (
                        <button
                          aria-label={chatT("deleteStashItem")}
                          className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-destructive"
                          onClick={onDelete}
                          title={chatT("deleteStashItem")}
                          type="button"
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      ) : null}
                    </div>
                  ) : null
                ) : (
                  <div className="ml-auto flex items-center gap-1">
                    <UsageLimitsPopover
                      key={`${selectedProvider}`}
                      provider={selectedProvider}
                    />
                    <Context
                      maxTokens={contextWindow}
                      modelId={modelId}
                      usage={contextUsage}
                      usedTokens={contextUsedTokens}
                    >
                      <ContextTrigger
                        className="h-7 gap-1.5 border-none bg-transparent px-2 text-xs text-muted-foreground shadow-none hover:bg-accent hover:text-foreground"
                        title={chatT("contextUsage")}
                      />
                      <ContextContent side="top" align="end">
                        <ContextContentHeader />
                        <ContextContentBody className="space-y-1.5">
                          <ContextInputUsage />
                          <ContextOutputUsage />
                          <ContextReasoningUsage />
                          <ContextCacheUsage />
                        </ContextContentBody>
                      </ContextContent>
                    </Context>
                  </div>
                )}
              </div>
            </div>
          </Sparkles>
        </div>
      </div>
    </div>
  );
};
