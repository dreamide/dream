import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import type { ChatStatus } from "ai";
import { Inbox } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";
import type { PromptInputMessage } from "@/components/ai-elements/prompt-input";
import { settingsForHost } from "@/components/ide/store/host-preferences";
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
import { getFirstActiveDiffChatId } from "./diff-feedback";
import { AppShellPlaceholder } from "./ide-helpers";
import { useIdeStore } from "./ide-store";
import { RightPanelExpandButton } from "./right-panel-expand-button";
import { RightPanelHeaderIconButton } from "./right-panel-header-icon-button";
import { useHostAway } from "./ssh/host-away-notice";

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

// Stash items store portable text. Only save or run the version that
// requested serialization if discovery completes after the editor changed.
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
    draft,
    hostId,
    projectPath,
    modelSelection: { selectedProvider },
  } = props;
  const matches = (other: ChatComposerProps | null) =>
    other?.isActive &&
    other.draft === draft &&
    other.hostId === hostId &&
    other.projectPath === projectPath &&
    other.modelSelection.selectedProvider === selectedProvider;
  const submit = async (prompt: PromptInputMessage) => {
    if (!matches(current.current) || matches(pending.current)) return;
    pending.current = props;
    const stillCurrent = () =>
      pending.current === props && matches(current.current);
    try {
      const sent = await serializeForProvider(draft, selectedProvider, {
        hostId,
        projectPath,
      }).catch((error) => {
        if (!stillCurrent()) return null;
        toast.error(error.message);
        throw error;
      });
      if (!sent || !stillCurrent()) return;
      await current.current?.onSubmit({
        ...prompt,
        text: sent.text,
        references: sent.references,
      });
    } finally {
      if (pending.current === props) pending.current = null;
    }
  };
  return <ChatComposer {...props} onSubmit={submit} />;
};

const StashItemComposer = ({
  allModelOptions,
  hostId,
  isActive,
  item,
  onDelete,
  onSubmit,
  onUpdate,
  projectId,
  projectPath,
}: {
  allModelOptions: ChatPanelModelOption[];
  /** The project's Host (`getProjectHostId`). */
  hostId: string;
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

  const handleSubmit = useCallback(
    async (prompt: PromptInputMessage) => {
      onUpdate((current) => ({
        ...current,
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
      hostId={hostId}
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
      draft={item}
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
  const settings = useIdeStore((s) =>
    settingsForHost(s, getProjectHostId(project)),
  );
  const defaultSelection =
    project.useProjectModel && project.model
      ? project
      : getDefaultModelSelection(settings);
  const [draft, setDraft] = useState<ComposerDraft>(EMPTY_DRAFT);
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
      if (!text && references.length === 0) {
        return;
      }

      onSubmit({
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
      chatProvider={provider}
      className="px-3 pb-3"
      contextWindow={0}
      contextUsedTokens={0}
      hideUsageAndContext
      hostId={getProjectHostId(project)}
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
  const allModelOptions = useChatModelOptions(
    getProjectHostId(project),
    active && !away,
  );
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
      <div className="flex min-h-[50px] items-center gap-2 border-b border-surface-200 bg-surface-50 px-3 py-2 text-sm font-medium dark:border-surface-800 dark:bg-surface-900">
        <RightPanelHeaderIconButton icon={Inbox} onClose={onClosePanel} />
        <span>{commonT("stash")}</span>
        <div className="flex-1" />
        {onToggleExpanded ? (
          <RightPanelExpandButton
            expanded={expanded}
            onToggle={onToggleExpanded}
          />
        ) : null}
      </div>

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
                hostId={getProjectHostId(project)}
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
