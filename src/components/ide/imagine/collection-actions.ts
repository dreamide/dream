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
} from "../named-projects";
import { hostHasCapability } from "../store/host-capabilities";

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
  return (name: string) => save({ ...(existing ? {} : startingModel()), name });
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
  useIdeStore.getState().bumpProjectFilesRefreshKey(project.id);
};

let creatingFirst: Promise<void> | null = null;

/**
 * Shows the collection used last. The first visit makes one, named `name`,
 * so there is somewhere to create an image at once.
 */
export const openImagineView = async (name: string) => {
  if (openNamedProjects(IMAGE_KIND)) return;
  creatingFirst ??= collectionEditor()(name).finally(() => {
    creatingFirst = null;
  });
  await creatingFirst;
};
