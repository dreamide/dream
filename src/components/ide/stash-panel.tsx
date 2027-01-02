import type { ChatStatus } from "ai";
import { Inbox } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import type {
  PromptAttachmentFiles,
  PromptAttachmentState,
  PromptInputMessage,
} from "@/components/ai-elements/prompt-input";
import {
  clearAttachments,
  convertBlobUrlToDataUrl,
} from "@/components/ai-elements/prompt-input-files";
import { Switch } from "@/components/ui/switch";
import { getDefaultModelSelection } from "@/lib/ide-defaults";
import { DEFAULT_SPARKLES_PALETTE } from "@/lib/sparkles-palettes";
import type {
  ChatPermissionMode,
  ModelSpeed,
  ProjectConfig,
  ReasoningEffort,
  StashItem,
} from "@/types/ide";
import { ChatComposer, type ChatComposerProps } from "./chat/chat-composer";
import {
  type ChatPanelModelOption,
  resolveChatModelSelection,
} from "./chat/chat-model-selection";
import { useChatModelOptions } from "./chat/chat-panel-hooks";
import type { ComposerDraft } from "./chat/composer-draft";
import { serializeForProvider } from "./chat/provider-skills";
import type { ChatTodoSummary } from "./chat/todo-list";
import { chatAcceptsMessage } from "./chat-activity";
import { useHostAway } from "./connection/host-away-notice";
import { getFirstActiveDiffChatId } from "./diff-feedback";
import { AppShellPlaceholder } from "./ide-helpers";
import { useIdeStore } from "./ide-store";
import { RightPanelHeader } from "./right-panel-header";

const EMPTY_TODO_SUMMARY: ChatTodoSummary = {
  completedCount: 0,
  currentCount: 0,
  currentTaskNumber: 0,
  todos: [],
  totalCount: 0,
};

const READY_STATUS: ChatStatus = "ready";

export interface StashPanelProps {
  active?: boolean;
  expanded?: boolean;
  onClosePanel: () => void;
  onToggleExpanded?: () => void;
  project: ProjectConfig;
}

const EMPTY_DRAFT: ComposerDraft = { references: [], text: "" };
const NO_FILES: PromptAttachmentFiles = [];

/** The same attachments, whether or not they have been read meanwhile. */
const sameFiles = (
  a: PromptAttachmentFiles = NO_FILES,
  b: PromptAttachmentFiles = NO_FILES,
) => a.length === b.length && a.every((file, index) => file.id === b[index].id);

/** `files` with the URLs the composer read for them on submit. */
const withSubmittedUrls = (
  files: PromptAttachmentFiles,
  submitted: PromptInputMessage["files"],
) =>
  files.map((file, index) => ({
    ...file,
    url: submitted[index]?.url ?? file.url,
  }));

/**
 * A stash item's attachments. The item holds them, so they outlive the panel;
 * each is shown at once and replaced by its data URL, which can be saved.
 */
const useStashItemAttachments = (
  item: StashItem,
  onUpdate: (updater: (current: StashItem) => StashItem) => void,
): PromptAttachmentState => {
  const setFiles: PromptAttachmentState[1] = (next) => {
    let added: PromptAttachmentFiles = [];
    onUpdate((current) => {
      const before = current.files ?? [];
      const files = typeof next === "function" ? next(before) : next;
      const known = new Set(before.map((file) => file.id));
      added = files.filter(
        (file) => !known.has(file.id) && file.url.startsWith("blob:"),
      );
      return { ...current, files };
    });
    for (const { id, url } of added)
      void convertBlobUrlToDataUrl(url).then((dataUrl) => {
        if (!dataUrl) return;
        onUpdate((current) => ({
          ...current,
          files: current.files?.map((file) =>
            file.id === id ? { ...file, url: dataUrl } : file,
          ),
        }));
        URL.revokeObjectURL(url);
      });
  };
  return [item.files ?? NO_FILES, setFiles];
};

// Stash items store portable text. Only save or run the version that
// requested serialization if discovery completes after the editor changed.
// A submit that does nothing throws, so the composer keeps its attachments.
const StashComposer = (props: ChatComposerProps) => {
  const current = useRef<ChatComposerProps | null>(null);
  const pending = useRef<ChatComposerProps | null>(null);
  useLayoutEffect(() => {
    current.current = props;
    return () => {
      current.current = null;
    };
  }, [props]);

  const {
    attachmentState,
    draft,

    projectPath,
    modelSelection: { selectedProvider },
  } = props;
  const matches = (other: ChatComposerProps | null) =>
    other?.isActive &&
    other.draft === draft &&
    sameFiles(other.attachmentState?.[0], attachmentState?.[0]) &&
    other.projectPath === projectPath &&
    other.modelSelection.selectedProvider === selectedProvider;
  const submit = async (prompt: PromptInputMessage) => {
    if (!matches(current.current) || matches(pending.current))
      throw new Error("The stash draft is not ready to submit.");
    pending.current = props;
    const stillCurrent = () =>
      pending.current === props && matches(current.current);
    try {
      const sent = await serializeForProvider(draft, selectedProvider, {
        projectPath,
      }).catch((error) => {
        if (!stillCurrent()) return null;
        toast.error(error.message);
        throw error;
      });
      if (!sent || !stillCurrent())
        throw new Error("The stash draft changed before it was submitted.");
      await current.current?.onSubmit({
        ...prompt,
        text: sent.text,
        references: sent.references,
      });
    } finally {
      if (pending.current === props) pending.current = null;
    }
  };
  return (
    <ChatComposer {...props} clearOnSubmit="after-success" onSubmit={submit} />
  );
};

const StashItemComposer = ({
  allModelOptions,

  isActive,
  item,
  onDelete,
  onSubmit,
  onUpdate,
  projectId,
  projectPath,
}: {
  allModelOptions: ChatPanelModelOption[];

  isActive: boolean;
  item: StashItem;
  onDelete: () => void;
  onSubmit: () => string | null;
  onUpdate: (updater: (current: StashItem) => StashItem) => void;
  projectId: string;
  projectPath: string;
}) => {
  const browserT = useTranslations("browser");
  const toggleId = useId();
  const newChat = item.newChat !== false;
  const canSubmit = useIdeStore((state) => {
    if (state.activeProjectId !== projectId) return false;
    if (newChat) return true;
    const project = state.projects.find((entry) => entry.id === projectId);
    const chatId = getFirstActiveDiffChatId(project, state.chats);
    return !!chatId && chatAcceptsMessage(state, chatId);
  });
  const selection = resolveChatModelSelection(item, allModelOptions);
  const attachmentState = useStashItemAttachments(item, onUpdate);
  // Reading an attachment changes the item but not what is written in it.
  const { references, text } = item;
  const draft = useMemo(() => ({ references, text }), [references, text]);

  const handleSubmit = useCallback(
    async (prompt: PromptInputMessage) => {
      onUpdate((current) => ({
        ...current,
        files: withSubmittedUrls(current.files ?? [], prompt.files),
        references: prompt.references ?? [],
        text: prompt.text,
      }));
      if (!onSubmit()) {
        const message =
          "Unable to send. Open an available chat or enable New chat.";
        toast.error(message);
        throw new Error(message);
      }
    },
    [onSubmit, onUpdate],
  );

  return (
    <StashComposer
      attachmentState={attachmentState}
      chatProvider={item.provider}
      className="px-3 pb-3"
      contextWindow={0}
      contextUsedTokens={0}
      hideUsageAndContext
      footerActions={
        <label
          htmlFor={toggleId}
          className="flex h-7 cursor-pointer items-center gap-2 whitespace-nowrap text-xs font-medium text-muted-foreground"
        >
          <Switch
            id={toggleId}
            size="sm"
            checked={newChat}
            onCheckedChange={(checked) =>
              onUpdate((current) => ({ ...current, newChat: checked }))
            }
          />
          {browserT("feedbackNewChat")}
        </label>
      }
      isActive={isActive && canSubmit}
      isProcessing={false}
      modelId=""
      modelSelection={selection}
      onDelete={onDelete}
      onModelChange={(nextOption) =>
        onUpdate((current) => ({
          ...current,
          model: nextOption.id,
          modelSpeed: "standard",
          provider: nextOption.provider,
          reasoningEffort: null,
        }))
      }
      onModelSpeedChange={(modelSpeed) =>
        onUpdate((current) => ({ ...current, modelSpeed }))
      }
      onPermissionModeChange={(permissionMode) =>
        onUpdate((current) => ({ ...current, permissionMode }))
      }
      onDraftChange={({ text, references }) =>
        onUpdate((current) => ({ ...current, text, references }))
      }
      onReasoningEffortChange={(reasoningEffort) =>
        onUpdate((current) => ({
          ...current,
          reasoningEffort:
            reasoningEffort === "medium" ? null : reasoningEffort,
        }))
      }
      onSubmit={handleSubmit}
      permissionMode={item.permissionMode}
      projectPath={projectPath}
      promptDomId={`stash-item-${item.id}`}
      promptInputDomId={`stash-item-input-${item.id}`}
      draft={draft}
      sparklesPalette={DEFAULT_SPARKLES_PALETTE}
      status={READY_STATUS}
      todoSummary={EMPTY_TODO_SUMMARY}
    />
  );
};

const StashDraftComposer = ({
  allModelOptions,
  isActive,
  onSubmit,
  project,
}: {
  allModelOptions: ChatPanelModelOption[];
  isActive: boolean;
  onSubmit: (item: Omit<StashItem, "createdAt" | "id" | "updatedAt">) => void;
  project: ProjectConfig;
}) => {
  const settings = useIdeStore((s) => s.settings);
  const defaultSelection =
    project.useProjectModel && project.model
      ? project
      : getDefaultModelSelection(settings);
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
  const attachmentState = useState<PromptAttachmentFiles>(NO_FILES);
  const [files] = attachmentState;
  const filesRef = useRef(files);
  useEffect(() => {
    filesRef.current = files;
  }, [files]);
  useEffect(
    () => () => {
      clearAttachments(filesRef.current);
    },
    [],
  );
  const [permissionMode, setPermissionMode] = useState<ChatPermissionMode>(
    project.defaultPermissionMode ?? settings.defaultPermissionMode,
  );
  const [provider, setProvider] = useState(
    defaultSelection.model ? defaultSelection.provider : project.provider,
  );
  const [model, setModel] = useState(defaultSelection.model || project.model);
  const [modelSpeed, setModelSpeed] = useState<ModelSpeed>(
    defaultSelection.model ? defaultSelection.modelSpeed : project.modelSpeed,
  );
  const [reasoningEffort, setReasoningEffort] =
    useState<ReasoningEffort | null>(
      defaultSelection.model
        ? defaultSelection.reasoningEffort
        : project.reasoningEffort,
    );
  const selection = resolveChatModelSelection(
    { model, modelSpeed, provider, reasoningEffort },
    allModelOptions,
  );

  const handleSubmit = useCallback(
    async (prompt: PromptInputMessage) => {
      const text = prompt.text.trim();
      const references = prompt.references ?? [];
      if (!text && references.length === 0 && files.length === 0) {
        return;
      }

      onSubmit({
        files: withSubmittedUrls(files, prompt.files),
        model: selection.selectedModel,
        modelSpeed: selection.selectedModelSpeed,
        permissionMode,
        provider: selection.selectedProvider,
        reasoningEffort:
          selection.selectedReasoningEffort === "medium"
            ? null
            : selection.selectedReasoningEffort,
        references,
        text,
      });
      setDraft(EMPTY_DRAFT);
    },
    [
      files,
      onSubmit,
      permissionMode,
      selection.selectedModel,
      selection.selectedModelSpeed,
      selection.selectedProvider,
      selection.selectedReasoningEffort,
    ],
  );

  return (
    <StashComposer
      attachmentState={attachmentState}
      chatProvider={provider}
      className="px-3 pb-3"
      contextWindow={0}
      contextUsedTokens={0}
      hideUsageAndContext
      isActive={isActive}
      isProcessing={false}
      modelId=""
      modelSelection={selection}
      onModelChange={(nextOption) => {
        setProvider(nextOption.provider);
        setModel(nextOption.id);
        setModelSpeed("standard");
        setReasoningEffort(null);
      }}
      onModelSpeedChange={setModelSpeed}
      onPermissionModeChange={setPermissionMode}
      onDraftChange={setDraft}
      onReasoningEffortChange={(effort) =>
        setReasoningEffort(effort === "medium" ? null : effort)
      }
      onSubmit={handleSubmit}
      permissionMode={permissionMode}
      projectPath={project.path}
      promptDomId="stash-draft"
      promptInputDomId="stash-draft-input"
      draft={draft}
      sparklesPalette={DEFAULT_SPARKLES_PALETTE}
      status={READY_STATUS}
      todoSummary={EMPTY_TODO_SUMMARY}
    />
  );
};

const StashPanelImpl = ({
  active = true,
  expanded = false,
  onClosePanel,
  onToggleExpanded,
  project,
}: StashPanelProps) => {
  const commonT = useTranslations("common");
  const stashT = useTranslations("stash");
  const away = useHostAway(project);
  const allModelOptions = useChatModelOptions(active && !away, project);
  const stashItems = useIdeStore(
    (state) =>
      state.projects.find((entry) => entry.id === project.id)?.ui.stashItems ??
      project.ui.stashItems,
  );
  const addStashItem = useIdeStore((state) => state.addStashItem);
  const updateStashItem = useIdeStore((state) => state.updateStashItem);
  const deleteStashItem = useIdeStore((state) => state.deleteStashItem);
  const executeStashItem = useIdeStore((state) => state.executeStashItem);

  const handleAdd = useCallback(
    (item: Omit<StashItem, "createdAt" | "id" | "updatedAt">) => {
      addStashItem(project.id, item);
    },
    [addStashItem, project.id],
  );

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <RightPanelHeader
        expanded={expanded}
        icon={Inbox}
        onClose={onClosePanel}
        onToggleExpanded={onToggleExpanded}
        title={commonT("stash")}
      />

      <div className="min-h-0 flex-1 overflow-y-auto" data-right-panel-body>
        {stashItems.length === 0 ? (
          <div className="p-3">
            <AppShellPlaceholder message={stashT("empty")} />
          </div>
        ) : (
          <div className="flex flex-col pt-3">
            {stashItems.map((item) => (
              <StashItemComposer
                allModelOptions={allModelOptions}
                isActive={active}
                item={item}
                key={item.id}
                onDelete={() => deleteStashItem(project.id, item.id)}
                onSubmit={() => executeStashItem(project.id, item.id)}
                onUpdate={(updater) =>
                  updateStashItem(project.id, item.id, updater)
                }
                projectId={project.id}
                projectPath={project.path}
              />
            ))}
          </div>
        )}
      </div>

      <StashDraftComposer
        allModelOptions={allModelOptions}
        isActive={active}
        onSubmit={handleAdd}
        project={project}
      />
    </div>
  );
};

export const StashPanel = memo(StashPanelImpl);
StashPanel.displayName = "StashPanel";
