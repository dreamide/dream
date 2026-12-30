import { getDesktopApi } from "@/lib/electron";
import {
  findModelOption as findProtocolModelOption,
  narrowModelSelection,
} from "@/lib/models";
import type {
  AiProvider,
  AppSettings,
  ChatConfig,
  ModelSpeed,
  ProjectConfig,
  ReasoningEffort,
} from "@/types/ide";
import { MODEL_SPEED_OPTIONS, REASONING_EFFORT_OPTIONS } from "../ide-types";
import { canCreateImages } from "../imagine/image-providers";
import { isCollectionProject } from "../project-kind";
import { hostModelGroups } from "../store/host-preferences";
import type { IdeState } from "../store/ide-store-types";

/** A model the composer's picker offers. */
export interface ChatPanelModelOption {
  contextWindow?: number;
  id: string;
  installed: boolean;
  label: string;
  provider: AiProvider;
  reasoningEfforts: ReasoningEffort[];
  speedTiers: ModelSpeed[];
  unavailable?: boolean;
}

export interface ChatModelSelection {
  allModelOptions: ChatPanelModelOption[];
  availableModelSpeedTiers: ModelSpeed[];
  availableReasoningEfforts: ReasoningEffort[];
  /** Empty when no model is enabled. */
  selectedModel: string;
  selectedModelOption: ChatPanelModelOption | undefined;
  selectedModelSpeed: ModelSpeed;
  selectedProvider: AiProvider;
  /** `null` when the model has no reasoning control. */
  selectedReasoningEffort: ReasoningEffort | null;
}

/**
 * The saved choices a model selection is resolved from. Chats and stash
 * items both carry these.
 */
export type ChatModelChoice = Pick<
  ChatConfig,
  "model" | "modelSpeed" | "provider" | "reasoningEffort"
>;

export const getChatModelOptions = (
  settings: AppSettings,
  providerModels: IdeState["providerModels"],
  remote = false,
): ChatPanelModelOption[] =>
  hostModelGroups(settings, providerModels, remote).flatMap(
    ({ provider, models, installed, unavailable }) => {
      return models.map((model) => ({
        contextWindow: model.contextWindow,
        id: model.id,
        installed,
        label: model.label,
        provider,
        reasoningEfforts: model.reasoningEfforts ?? [],
        speedTiers: model.speedTiers ?? [],
        unavailable: unavailable?.has(model.id),
      }));
    },
  );

/**
 * The models a Project's chats can use: in a collection of images, those of
 * the providers whose agents can create one. A provider that is not installed
 * is left out there once another can.
 */
export const modelOptionsForProject = (
  options: ChatPanelModelOption[],
  project: Pick<ProjectConfig, "standalone">,
  providerModels: IdeState["providerModels"],
) => {
  if (!isCollectionProject(project)) return options;
  const capable = options.filter(({ provider }) =>
    canCreateImages(provider, providerModels),
  );
  const installed = capable.filter((option) => option.installed);
  return installed.length > 0 ? installed : capable;
};

export const chatOptionsForHost = (
  state: IdeState,
  project: Pick<ProjectConfig, "standalone">,
) =>
  modelOptionsForProject(
    getChatModelOptions(
      state.settings,
      state.providerModels,
      !!getDesktopApi()?.externalOrigin,
    ),
    project,
    state.providerModels,
  );

/**
 * The model, speed and reasoning effort a chat actually runs with: its saved
 * choices, narrowed to what is currently connected and supported. Shared by
 * the chat panel and the stash (what the controls show) and the chat runtime
 * (what is sent).
 */
export const resolveChatModelSelection = (
  chat: ChatModelChoice,
  allModelOptions: ChatPanelModelOption[],
): ChatModelSelection => {
  const narrowed = narrowModelSelection(chat, allModelOptions);
  return {
    allModelOptions,
    availableModelSpeedTiers: narrowed.availableModelSpeedTiers,
    availableReasoningEfforts: narrowed.availableReasoningEfforts,
    selectedModel: narrowed.model,
    selectedModelOption: narrowed.option,
    selectedModelSpeed: narrowed.modelSpeed,
    selectedProvider: narrowed.provider,
    selectedReasoningEffort: narrowed.reasoningEffort,
  };
};

/** What the composer's model, effort and speed pickers show for a selection. */
export const getModelSelectionControls = (selection: ChatModelSelection) => ({
  modelLabel: selection.selectedModelOption?.label ?? selection.selectedModel,
  modelValue: selection.selectedModelOption?.id,
  /** Offered efforts, in the app's canonical order. */
  reasoningEfforts: REASONING_EFFORT_OPTIONS.map(({ value }) => value).filter(
    (value) => selection.availableReasoningEfforts.includes(value),
  ),
  /** The effort control's value; models with no control never show it. */
  reasoningEffort: selection.selectedReasoningEffort ?? "medium",
  speeds: MODEL_SPEED_OPTIONS.map(({ value }) => value).filter((value) =>
    selection.availableModelSpeedTiers.includes(value),
  ),
});

/**
 * The option a model picker's value names. Two providers can offer the same
 * model id; the chat's current provider wins the tie.
 */
export const findModelOption = (
  allModelOptions: ChatPanelModelOption[],
  id: string,
  preferredProvider: AiProvider,
) => findProtocolModelOption(allModelOptions, id, preferredProvider);
