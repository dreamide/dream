import { BOT_KIND } from "@dream/desktop-shared/views.js";
import { ApiError, apiClient } from "@/lib/api-client";
import {
  createDefaultChatConfig,
  createProjectConfig,
} from "@/lib/ide-defaults";
import type { ProjectConfig } from "@/types/ide";
import { chatTurnOutcomes } from "../chat-turn-outcome";
import {
  applyHostCatalogChanges,
  chatQueues,
  fileEditorSessions,
  hostCatalogBaselines,
  hostReach,
  reloadHostCatalog,
  terminalSessionOwner,
  useIdeStore,
} from "../ide-store";
import { isBotProject, shownStandaloneProject } from "../project-kind";
import { hostHasCapability } from "../store/host-capabilities";
import { commitWorkspaceRemoval } from "../store/project-runtime-state";
import { busyStandaloneProjectIds } from "../store/standalone-chat-actions";
import { showStandaloneProject } from "../store/workspace-document";

export type BotSettings = Pick<
  ProjectConfig,
  | "model"
  | "provider"
  | "reasoningEffort"
  | "modelSpeed"
  | "name"
  | "icon"
  | "defaultChatPrompt"
>;
const state = () => useIdeStore.getState();
const hasUnsavedFiles = (id: string) => fileEditorSessions.dirty(id).length > 0;
const bots = () =>
  [...state().projects, ...state().closedProjects].filter(isBotProject);

export function showBot(id: string) {
  const bot = bots().find((item) => item.id === id);
  if (!bot) return;
  state().cancelChatVisit();
  const current = state();
  const keepOpen = busyStandaloneProjectIds(current, hasUnsavedFiles);
  const removal = showStandaloneProject(
    current,
    current.settings,
    bot.path,
    { keepOpen },
    BOT_KIND,
  );
  void commitWorkspaceRemoval(
    useIdeStore.setState,
    terminalSessionOwner,
    removal,
  );
  if (removal.chatId) chatTurnOutcomes.seen([removal.chatId]);
}

export function openBotsView() {
  const bot =
    shownStandaloneProject(
      state().projects,
      state().activeProjectId,
      BOT_KIND,
    ) ?? shownStandaloneProject(state().closedProjects, null, BOT_KIND);
  if (!bot) return false;
  showBot(bot.id);
  return true;
}

export function botsReady() {
  return (
    hostReach.isReady(state()) &&
    !state().persistenceBlocked &&
    hostHasCapability("chat-prompts")
  );
}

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

// Keep the same folder, Project and draft ids across retries of this form.
export function botEditor(existing?: ProjectConfig) {
  let id = existing?.id ?? crypto.randomUUID();
  let path = existing?.path;
  const draftId = crypto.randomUUID();
  let uncertain = false;
  return async (fields: BotSettings) => {
    if (!botsReady()) throw new Error("Host unavailable.");
    if (uncertain) await reloadHostCatalog();
    const before = bots().find((item) => item.id === id);
    if (existing && !before) throw new Error("Bot no longer exists.");
    if (!path) {
      // Until we know the path no catalog write has been attempted. A lost
      // folder receipt can leave an empty directory for the Host to sweep.
      id = crypto.randomUUID();
      const folder = await apiClient.createKindFolder({
        kind: BOT_KIND,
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
        kind: BOT_KIND,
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
      throw new Error("Unable to save bot.");
    if (result.frozenPromptIds?.length) {
      // A turn on another desktop won the race. Keep its original prompt.
      await reloadHostCatalog();
    } else applyHostCatalogChanges(changes);
    uncertain = false;
    if (!existing) showBot(id);
  };
}

export function botBusy(id: string) {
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

export async function deleteBot(id: string) {
  if (!botsReady() || !bots().some((bot) => bot.id === id)) return "failed";
  if (botBusy(id)) return "busy";
  const changes = { removedProjectIds: [id] };
  try {
    const result = await hostCatalogBaselines.sync().commitChanges(changes);
    if (!result.removedProjectIds.includes(id)) return "failed";
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) return "busy";
    await reloadHostCatalog();
    if (bots().some((bot) => bot.id === id)) throw error;
    return null;
  }
  const next = shownStandaloneProject(
    bots().filter((bot) => bot.id !== id),
    null,
    BOT_KIND,
  );
  if (next && state().activeProjectId === id) showBot(next.id);
  applyHostCatalogChanges(changes);
  return null;
}
