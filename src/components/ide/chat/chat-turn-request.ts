// Build one durable submission after skill resolution. The same message id
// is reused when a lost receipt leaves the outcome uncertain.
import type { ImageEdit } from "@dream/protocol/image-edits.js";
import type { FileUIPart, UIMessage } from "ai";
import { ApiError, apiClient } from "@/lib/api-client";
import { getDesktopApi } from "@/lib/electron";
import type { ProjectReference } from "@/types/ide";
import { hostCatalogBaselines, useIdeStore } from "../ide-store";
import { isBotProject } from "../project-kind";
import { PROVIDER_PRESENTATION } from "../provider-presentation";
import {
  HUB_API_CAPABILITY,
  hostHasCapability,
} from "../store/host-capabilities";
import { hostKeepsSettings } from "../store/host-settings-sync";
import type { IdeState } from "../store/ide-store-types";
import {
  type ChatModelSelection,
  chatOptionsForHost,
  resolveChatModelSelection,
} from "./chat-model-selection";
import { followSubmission } from "./chat-runtime";
import { chatT, modelT } from "./chat-translations";

/** Preflight allows an unknown CLI while its inventory loads. The final
 * check requires an installed model after an explicit refresh. */
export function modelProblem(
  { selectedModel, selectedModelOption, selectedProvider }: ChatModelSelection,
  listings: IdeState["providerModels"],
  stage: "preflight" | "submit",
) {
  const provider = listings[selectedProvider];
  const missing =
    stage === "submit"
      ? selectedModel && !selectedModelOption?.installed
      : !provider.installed &&
        (provider.error || (listings.fetchedAt && !provider.loading));
  if (missing)
    return {
      status: "refused",
      reason: "provider-unavailable",
      message: chatT("providerCliUnavailable", {
        provider: PROVIDER_PRESENTATION[selectedProvider].label,
      }),
    } as const;
  if (!selectedModel || selectedModelOption?.unavailable)
    return {
      status: "refused",
      reason: "no-model",
      message:
        selectedModel && selectedModelOption
          ? chatT("remoteModelUnavailable", {
              model: selectedModelOption.label,
            })
          : chatT("enableModelFirst"),
    } as const;
  return null;
}

/** A message ready for the host: serialized, with the skills it mentions. */
interface ChatTurnPrompt {
  files: FileUIPart[];
  imageEdit?: ImageEdit;
  references: ProjectReference[];
  /** `$skill` names the text mentions; shown on the sent message. */
  skills: string[];
  text: string;
}

const formatProjectReferencesForPrompt = (references: ProjectReference[]) =>
  references
    .map((reference) => `- ${reference.kind}: ${reference.path}`)
    .join("\n");

/**
 * How long a new chat shows its title being written, at most: a little
 * longer than its Host gives the title model.
 */
const TITLE_WAIT_MS = 65_000;

/**
 * Shows `chatId`'s title as being written until its Host's title arrives
 * (the Host titles a chat from its first message) or a while has passed.
 * Answers the stop, for a submission that failed.
 */
const awaitHostTitle = (chatId: string, untitled: string) => {
  const store = useIdeStore;
  store.getState().setChatTitleGenerating(chatId, true);
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    unsubscribe();
    clearTimeout(timer);
    store.getState().setChatTitleGenerating(chatId, false);
  };
  const unsubscribe = store.subscribe((state) => {
    const chat = state.chats.find((item) => item.id === chatId);
    if (!chat || chat.title !== untitled) finish();
  });
  const timer = setTimeout(finish, TITLE_WAIT_MS);
  return finish;
};

const createTurnMessage = (prompt: ChatTurnPrompt): UIMessage => {
  const parts: UIMessage["parts"] = [
    ...prompt.files,
    ...(prompt.text ? [{ type: "text" as const, text: prompt.text }] : []),
  ];
  if (!parts.length)
    parts.push({
      type: "text",
      text: formatProjectReferencesForPrompt(prompt.references),
    });
  return {
    id: crypto.randomUUID(),
    role: "user",
    parts,
    metadata: {
      createdAt: new Date().toISOString(),
      projectReferences: prompt.references,
      ...(prompt.imageEdit ? { imageEdit: prompt.imageEdit } : {}),
      ...(prompt.skills.length ? { skillMentions: prompt.skills } : {}),
    },
  };
};

/** Start showing the message synchronously, before the composer retires its draft. */
export const startChatTurn = async (chatId: string, prompt: ChatTurnPrompt) => {
  const message = createTurnMessage(prompt);
  return followSubmission(chatId, message, () =>
    submitTurn(chatId, prompt, message),
  );
};

const submitTurn = async (
  chatId: string,
  prompt: ChatTurnPrompt,
  turnMessage: UIMessage,
): Promise<void> => {
  const state = useIdeStore.getState();
  const config = state.chats.find((item) => item.id === chatId);
  const project = config
    ? state.projects.find((item) => item.id === config.projectId)
    : undefined;
  if (!config || !project) throw new Error(chatT("notInActiveProject"));
  if (
    (config.chatPrompt || isBotProject(project)) &&
    !hostHasCapability("chat-prompts")
  )
    throw new Error(chatT("promptUnsupported"));
  if (config.branchedFrom) await state.ensureBranchSaved(chatId);

  const { selectedProvider } = resolveChatModelSelection(
    config,
    chatOptionsForHost(state, project),
  );
  if (
    !state.providerModels[selectedProvider].installed ||
    getDesktopApi()?.externalOrigin
  ) {
    await state.refreshProviderModels({ provider: selectedProvider });
  }
  const current = useIdeStore.getState();
  const settings = current.settings;
  const selection = resolveChatModelSelection(
    config,
    chatOptionsForHost(current, project),
  );
  const problem = modelProblem(selection, current.providerModels, "submit");
  if (problem) throw new Error(problem.message);
  const {
    selectedModel: activeModel,
    selectedModelOption: activeOption,
    selectedModelSpeed,
    selectedProvider: activeProvider,
    selectedReasoningEffort,
    availableModelSpeedTiers,
  } = selection;
  const projectReferences = prompt.references;
  const selectionMetadata = {
    model: activeModel,
    modelLabel: activeOption?.label ?? activeModel,
    modelSpeed: selectedModelSpeed,
    ...(availableModelSpeedTiers.length > 0
      ? { modelSpeedLabel: modelT(selectedModelSpeed) }
      : {}),
    ...(selectedReasoningEffort
      ? {
          reasoningEffort: selectedReasoningEffort,
          reasoningLabel: modelT(selectedReasoningEffort),
        }
      : {}),
  };

  const storedMessages = state.messagesByChatId[chatId] ?? [];
  // A Host with the Hub API titles a new chat from its first message.
  const stopAwaitingTitle =
    storedMessages.length === 0 &&
    !config.messageCount &&
    config.title === "New chat" &&
    hostHasCapability(HUB_API_CAPABILITY)
      ? awaitHostTitle(chatId, config.title)
      : null;
  const message: UIMessage = {
    ...turnMessage,
    metadata: {
      ...(turnMessage.metadata as Record<string, unknown>),
      ...selectionMetadata,
    },
  };

  const submission = {
    ...selectionMetadata,
    chatId,
    requestId: message.id,
    ...(config.chatPrompt !== undefined
      ? { chatPrompt: config.chatPrompt }
      : {}),
    message: message as Parameters<typeof apiClient.submitChat>[0]["message"],
    // Only the executing host supplies MCP credentials.
    ...(!hostKeepsSettings()
      ? { checkpointsEnabled: settings.changeCheckpoints }
      : {}),
    permissionMode: config.permissionMode,
    projectId: project.id,
    projectPath: project.path,
    projectReferences,
    provider: activeProvider,
  };
  try {
    await hostCatalogBaselines.ensureChat(project, config);
    try {
      await apiClient.submitChat(submission);
    } catch (error) {
      if (error instanceof ApiError && error.status < 500) throw error;
      // A lost receipt may hide a committed submission. Retry the exact ID;
      // the host returns its receipt without dispatching it twice.
      await apiClient.submitChat(submission);
    }
  } catch (error) {
    // Not submitted: no title is coming.
    stopAwaitingTitle?.();
    throw error;
  }
};
