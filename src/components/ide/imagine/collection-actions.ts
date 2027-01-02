import { IMAGE_KIND } from "@dream/desktop-shared/views.js";
import { apiClient } from "@/lib/api-client";
import { getDefaultModelSelection } from "@/lib/ide-defaults";
import type { ProjectConfig } from "@/types/ide";
import {
  chatOptionsForHost,
  resolveChatModelSelection,
} from "../chat/chat-model-selection";
import { useIdeStore } from "../ide-store";
import {
  canSaveNamedProjects,
  deleteNamedProject,
  namedProjectEditor,
  openNamedProjects,
  showNamedProject,
} from "../named-projects";
import { hostHasCapability } from "../store/host-capabilities";
import { removeChatImage } from "./chat-image";

/** Whether the Host saves created images into their collection. */
export const hostKeepsCollections = () =>
  hostHasCapability("image-collections");

export const collectionsReady = () =>
  canSaveNamedProjects() && hostKeepsCollections();

/** The model a new collection's chats start with: one that can create images. */
const startingModel = (): Partial<ProjectConfig> => {
  const state = useIdeStore.getState();
  const selection = resolveChatModelSelection(
    getDefaultModelSelection(state.settings),
    chatOptionsForHost(state, {
      standalone: { createdAt: "", kind: IMAGE_KIND },
    }),
  );
  return selection.selectedModelOption
    ? {
        model: selection.selectedModel,
        modelSpeed: selection.selectedModelSpeed,
        provider: selection.selectedProvider,
        reasoningEffort: selection.selectedReasoningEffort,
      }
    : {};
};

export const collectionEditor = (existing?: ProjectConfig) => {
  const save = namedProjectEditor(IMAGE_KIND, collectionsReady, existing);
  return async (name: string) => {
    const id = await save({ ...(existing ? {} : startingModel()), name });
    if (!existing) showNamedProject(id);
  };
};

export const deleteCollection = (id: string) =>
  deleteNamedProject(id, collectionsReady);

export const deleteCollectionImage = async (
  project: ProjectConfig,
  filePath: string,
) => {
  await apiClient.deleteCollectionImage({
    filePath,
    projectId: project.id,
    projectPath: project.path,
  });
  removeChatImage(project.path, filePath);
  useIdeStore.getState().bumpProjectFilesRefreshKey(project.id);
};

export const openImagineView = () => openNamedProjects(IMAGE_KIND);
