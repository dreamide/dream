import { BOT_KIND } from "@dream/desktop-shared/views.js";
import { ApiError, apiClient } from "@/lib/api-client";
import {
  createDefaultChatConfig,
  createProjectConfig,
} from "@/lib/ide-defaults";
import type { ProjectConfig } from "@/types/ide";
import { chatTurnOutcomes } from "./chat-turn-outcome";
import {
  applyHostCatalogChanges,
  chatQueues,
  fileEditorSessions,
  hostCatalogBaselines,
  hostReach,
  reloadHostCatalog,
  terminalSessionOwner,
  useIdeStore,
} from "./ide-store";
import {
  isNamedProject,
  type NAMED_KINDS,
  shownStandaloneProject,
} from "./project-kind";
import { commitWorkspaceRemoval } from "./store/project-runtime-state";
import { busyStandaloneProjectIds } from "./store/standalone-chat-actions";
import { showStandaloneProject } from "./store/workspace-document";

/** A kind of Project the user names and keeps: a bot or a collection. */
export type NamedKind = (typeof NAMED_KINDS)[number];

const state = () => useIdeStore.getState();
const hasUnsavedFiles = (id: string) => fileEditorSessions.dirty(id).length > 0;
const named = () =>
  [...state().projects, ...state().closedProjects].filter(isNamedProject);

export function showNamedProject(id: string) {
  const project = named().find((item) => item.id === id);
  if (!project?.standalone) return;
  state().cancelChatVisit();
  const current = state();
  const keepOpen = busyStandaloneProjectIds(current, hasUnsavedFiles);
  const removal = showStandaloneProject(
    current,
    current.settings,
    project.path,
    { keepOpen },
    project.standalone.kind,
  );
  void commitWorkspaceRemoval(
    useIdeStore.setState,
    terminalSessionOwner,
    removal,
  );
  if (removal.chatId) chatTurnOutcomes.seen([removal.chatId]);
}

/** Shows the Project of `kind` used last. False when there is none. */
export function openNamedProjects(kind: NamedKind) {
  const project =
    shownStandaloneProject(state().projects, state().activeProjectId, kind) ??
    (kind === BOT_KIND &&
      shownStandaloneProject(state().closedProjects, null, kind));
  if (!project) return false;
  showNamedProject(project.id);
  return true;
}

/** Whether this window can save Projects on its Host now. */
export const canSaveNamedProjects = () =>
  hostReach.isReady(state()) && !state().persistenceBlocked;

// Every desktop may have its own unused draft. Update those together with
// the defaults. The Host resolves a race with a first send in its writer.
function updatedDrafts(before: ProjectConfig, next: ProjectConfig) {
  const current = state();
  const { model, provider, modelSpeed, reasoningEffort } = next;
  return current.chats
    .filter(
      (chat) =>
        chat.projectId === before.id &&
        !chat.messageCount &&
        !chat.deletedAt &&
        !chat.branchedFrom &&
        !chat.delegatedByChatId &&
        !chat.schedule &&
        !chatQueues.views.getState().get(chat.id)?.queue?.runs.length &&
        !current.messagesByChatId[chat.id]?.length &&
        !current.sendingChatIds[chat.id] &&
        !current.awaitingAnswerChatIds[chat.id] &&
        !current.hostAwaitingApprovalChatIds[chat.id] &&
        !current.hostRunningChatIds[chat.id] &&
        !current.streamingChatIds[chat.id],
    )
    .map((chat) => {
      const inherits =
        chat.model === before.model &&
        chat.provider === before.provider &&
        chat.modelSpeed === before.modelSpeed &&
        chat.reasoningEffort === before.reasoningEffort;
      return {
        ...chat,
        chatPrompt: next.defaultChatPrompt,
        ...(inherits ? { model, provider, modelSpeed, reasoningEffort } : {}),
      };
    });
}

/**
 * Creates a Project of `kind`, or changes `existing`, on the Host. Keeps the
 * same folder, Project and draft ids across retries of one form.
 */
export function namedProjectEditor(
  kind: NamedKind,
  ready: () => boolean,
  existing?: ProjectConfig,
) {
  let id = existing?.id ?? crypto.randomUUID();
  let path = existing?.path;
  const draftId = crypto.randomUUID();
  let uncertain = false;
  return async (fields: Partial<ProjectConfig> & { name: string }) => {
    if (!ready()) throw new Error("Host unavailable.");
    if (uncertain) await reloadHostCatalog();
    const before = named().find((item) => item.id === id);
    if (existing && !before) throw new Error("This no longer exists.");
    if (!path) {
      // Until we know the path no catalog write has been attempted. A lost
      // folder receipt can leave an empty directory for the Host to sweep.
      id = crypto.randomUUID();
      const folder = await apiClient.createKindFolder({
        kind,
        name: fields.name,
        projectId: id,
      });
      path = folder.path;
    }
    const project: ProjectConfig = {
      ...(before ?? createProjectConfig(path, state().settings)),
      ...fields,
      id,
      useProjectModel: true,
      standalone: before?.standalone ?? {
        kind,
        createdAt: new Date().toISOString(),
      },
    };
    const chats = before
      ? updatedDrafts(before, project)
      : [
          {
            ...createDefaultChatConfig(project, state().settings),
            id: draftId,
          },
        ];
    const changes = { projects: [project], chats };
    uncertain = true;
    const result = await hostCatalogBaselines.sync().commitChanges(changes);
    if (
      !result.projectIds.includes(id) ||
      chats.some((chat) => !result.chatIds.includes(chat.id))
    )
      throw new Error("Unable to save.");
    if (result.frozenPromptIds?.length) {
      // A turn on another desktop won the race. Keep its original prompt.
      await reloadHostCatalog();
    } else applyHostCatalogChanges(changes);
    uncertain = false;
    if (!existing) showNamedProject(id);
  };
}

function isNamedProjectBusy(id: string) {
  const current = state();
  return (
    busyStandaloneProjectIds(current, hasUnsavedFiles).has(id) ||
    current.chats.some(
      (chat) =>
        chat.projectId === id &&
        chatQueues.views
          .getState()
          .get(chat.id)
          ?.queue?.runs.some((run) => run.status === "queued"),
    )
  );
}

/** Deletes the Project, its chats and its folder; answers why it could not. */
export async function deleteNamedProject(id: string, ready: () => boolean) {
  const kind = named().find((project) => project.id === id)?.standalone?.kind;
  if (!ready() || !kind) return "failed";
  if (isNamedProjectBusy(id)) return "busy";
  const changes = { removedProjectIds: [id] };
  try {
    const result = await hostCatalogBaselines.sync().commitChanges(changes);
    if (!result.removedProjectIds.includes(id)) return "failed";
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return "busy";
    await reloadHostCatalog();
    if (named().some((project) => project.id === id)) throw error;
    return null;
  }
  if (kind === BOT_KIND && state().activeProjectId === id) {
    const next = shownStandaloneProject(
      named().filter((project) => project.id !== id),
      null,
      kind,
    );
    if (next) showNamedProject(next.id);
  }
  applyHostCatalogChanges(changes);
  return null;
}
