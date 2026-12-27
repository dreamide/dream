import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import { createDefaultChatConfig } from "@/lib/ide-defaults";
import type { AppSettings, ProjectConfig } from "@/types/ide";
import { isOrdinaryProject, isStandaloneChatProject } from "../project-kind";
import {
  defaultsFor,
  isLiveChatOf,
  removalBetween,
  type SeededChat,
  settle,
  showInActiveColumn,
  showOnly,
  updateUi,
  type WorkspaceDocument,
  type WorkspaceRemoval,
  withoutOpenChats,
} from "./workspace-invariants";
import {
  activateProject,
  openProject,
  openStandaloneProject,
  withoutProjects,
} from "./workspace-projects";

// ---------------------------------------------------------------------------
// Chats
// ---------------------------------------------------------------------------

const appendDraft = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  project: ProjectConfig,
  placement: "active-column" | "split",
  title?: string,
) => {
  const projectId = project.id;
  const chat = createDefaultChatConfig(
    project,
    defaultsFor(doc, settings, getProjectHostId(project)),
    {
      title,
    },
  );
  return {
    chatId: chat.id,
    doc: settle(
      {
        ...doc,
        activeProjectId: projectId,
        chats: [...doc.chats, chat],
        draftChatIdByProject: {
          ...doc.draftChatIdByProject,
          [projectId]: chat.id,
        },
        messagesByChatId: { ...doc.messagesByChatId, [chat.id]: [] },
        projects: updateUi(doc.projects, projectId, (ui) =>
          placement === "active-column"
            ? showInActiveColumn(ui, chat.id)
            : {
                ...ui,
                activeChatId: chat.id,
                multiChat: true,
                openChatIds: [...ui.openChatIds, chat.id],
              },
        ),
      },
      settings,
    ),
  };
};

/**
 * Shows a fresh chat in the active chat's column. The project's draft (an
 * empty chat from an earlier `addChat`) is shown again instead of a new one
 * being created, unless `forceNew`.
 */
export const addChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  options: { forceNew?: boolean; title?: string } = {},
): { doc: WorkspaceDocument; chatId: string | null } => {
  const project = doc.projects.find((item) => item.id === projectId);
  if (!project) {
    return { chatId: null, doc };
  }

  const draftChatId = doc.draftChatIdByProject[projectId] ?? null;
  if (
    !options.forceNew &&
    draftChatId &&
    doc.chats.some(
      (chat) => chat.id === draftChatId && isLiveChatOf(chat, projectId),
    )
  ) {
    return {
      chatId: draftChatId,
      doc: settle(
        {
          ...doc,
          activeProjectId: projectId,
          projects: updateUi(doc.projects, projectId, (ui) =>
            showInActiveColumn(ui, draftChatId),
          ),
        },
        settings,
      ),
    };
  }

  return appendDraft(doc, settings, project, "active-column", options.title);
};

/** Opens a fresh split chat: a new column beside the project's open chats. */
export const addSplitChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
): { doc: WorkspaceDocument; chatId: string | null } => {
  const project = doc.projects.find((item) => item.id === projectId);
  if (!project) {
    return { chatId: null, doc };
  }

  return appendDraft(doc, settings, project, "split");
};

/**
 * Adds a chat branched from `sourceChatId`, with its transcript, and shows
 * it as a split chat next to the source. (`settle` shows a standalone
 * project's branch alone.)
 */
export const branchChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  { chat, messages }: SeededChat,
  sourceChatId: string,
): WorkspaceDocument =>
  settle(
    {
      ...doc,
      activeProjectId: chat.projectId,
      chats: [...doc.chats, chat],
      messagesByChatId: { ...doc.messagesByChatId, [chat.id]: messages },
      projects: updateUi(doc.projects, chat.projectId, (ui) => {
        const sourceIndex = ui.openChatIds.indexOf(sourceChatId);
        const insertAt =
          sourceIndex >= 0 ? sourceIndex + 1 : ui.openChatIds.length;
        return {
          ...ui,
          activeChatId: chat.id,
          multiChat: true,
          openChatIds: [
            ...ui.openChatIds.slice(0, insertAt),
            chat.id,
            ...ui.openChatIds.slice(insertAt),
          ],
        };
      }),
    },
    settings,
  );

/**
 * Makes `chatId` the project's active chat, showing it in the active column
 * unless it is already open. An id that is not a live chat of the project
 * falls back to the first one.
 */
export const focusChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  chatId: string | null,
): WorkspaceDocument =>
  settle(
    {
      ...doc,
      projects: updateUi(doc.projects, projectId, (ui) =>
        chatId &&
        doc.chats.some(
          (chat) => chat.id === chatId && isLiveChatOf(chat, projectId),
        )
          ? showInActiveColumn(ui, chatId)
          : { ...ui, activeChatId: chatId },
      ),
    },
    settings,
  );

export type ChatReveal = "search" | "standalone" | "open";

/**
 * Only search may restore an archived Chat. Notifications and history
 * visit live Chats in open Projects.
 */
export const chatDestination = (
  doc: WorkspaceDocument,
  chatId: string,
  intent: ChatReveal,
) => {
  const chat = doc.chats.find((item) => item.id === chatId);
  if (!chat || (intent !== "search" && chat.deletedAt !== null)) return null;
  const open = doc.projects.find((item) => item.id === chat.projectId);
  const project =
    open ??
    (intent !== "open" &&
      doc.closedProjects.find((item) => item.id === chat.projectId));
  if (
    !project ||
    (intent === "standalone" && !isStandaloneChatProject(project))
  )
    return null;
  return { chat, project, open: Boolean(open) };
};

/** Select both IDs in the same published document, after any Host reach. */
export const revealChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  target: NonNullable<ReturnType<typeof chatDestination>>,
  keepOpen?: ReadonlySet<string>,
) => {
  const { chat, project, open } = target;
  let next =
    chat.deletedAt === null ? doc : restoreChats(doc, settings, [chat.id]);
  if (project.standalone || !open) {
    const options = { hostId: getProjectHostId(project), keepOpen };
    const opened = project.standalone
      ? openStandaloneProject(
          next,
          settings,
          project.path,
          options,
          project.standalone.kind,
        )
      : openProject(next, settings, project.path, options);
    next = opened.doc;
  } else if (next.activeProjectId !== project.id) {
    next = activateProject(next, project.id);
  }
  return removalBetween(doc, focusChat(next, settings, project.id, chat.id));
};

/**
 * Opens an existing chat as a split chat, or focuses it where it is already
 * open. Only a Project opened as a folder has split chats.
 */
export const openSplitChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  chatId: string,
): WorkspaceDocument =>
  !isOrdinaryProject(
    doc.projects.find((project) => project.id === projectId),
  ) ||
  !doc.chats.some((chat) => chat.id === chatId && isLiveChatOf(chat, projectId))
    ? doc
    : settle(
        {
          ...doc,
          projects: updateUi(doc.projects, projectId, (ui) =>
            ui.openChatIds.includes(chatId)
              ? { ...ui, activeChatId: chatId }
              : {
                  ...ui,
                  activeChatId: chatId,
                  multiChat: true,
                  openChatIds: [...ui.openChatIds, chatId],
                },
          ),
        },
        settings,
      );

/** Archives a chat and the delegated tasks nested beneath it in history. */
export const deleteChat = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  chatId: string,
): WorkspaceRemoval => {
  if (!doc.chats.some((chat) => chat.id === chatId)) {
    return removalBetween(doc, doc);
  }

  const children = new Map<string, string[]>();
  for (const chat of doc.chats) {
    if (!chat.delegatedByChatId) continue;
    const siblings = children.get(chat.delegatedByChatId);
    if (siblings) siblings.push(chat.id);
    else children.set(chat.delegatedByChatId, [chat.id]);
  }

  const chatIds = new Set([chatId]);
  for (const id of chatIds) {
    for (const child of children.get(id) ?? []) chatIds.add(child);
  }
  return archiveChats(doc, settings, chatIds);
};

/** Soft-deletes the selected chats, settling focus once for the whole batch. */
export const archiveChats = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  chatIds: ReadonlySet<string>,
): WorkspaceRemoval => {
  const deletedAt = new Date().toISOString();
  const draftChatIdByProject = { ...doc.draftChatIdByProject };
  const chats = doc.chats.map((chat) => {
    if (!chatIds.has(chat.id) || chat.deletedAt !== null) return chat;
    if (draftChatIdByProject[chat.projectId] === chat.id)
      draftChatIdByProject[chat.projectId] = null;
    return { ...chat, deletedAt };
  });
  const closeColumns = (project: ProjectConfig) => {
    const ui = withoutOpenChats(project.ui, chatIds);
    return ui === project.ui ? project : { ...project, ui };
  };
  return removalBetween(
    doc,
    settle(
      {
        ...doc,
        chats,
        closedProjects: doc.closedProjects.map(closeColumns),
        draftChatIdByProject,
        projects: doc.projects.map(closeColumns),
      },
      settings,
    ),
  );
};

/**
 * Closes a chat's column beside others; the chat itself stays. The last
 * open column cannot be closed.
 */
export const closeChatColumn = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  chatId: string,
): WorkspaceDocument => {
  const project = doc.projects.find((item) => item.id === projectId);
  if (
    !project ||
    project.ui.openChatIds.length <= 1 ||
    !project.ui.openChatIds.includes(chatId)
  ) {
    return doc;
  }
  return settle(
    {
      ...doc,
      projects: updateUi(doc.projects, projectId, (ui) =>
        withoutOpenChats(ui, new Set([chatId])),
      ),
    },
    settings,
  );
};

/** Closes every column but `chatId`'s; the chats themselves stay. */
export const closeOtherChatColumns = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  chatId: string,
): WorkspaceDocument => {
  const project = doc.projects.find((item) => item.id === projectId);
  if (
    !project ||
    project.ui.openChatIds.length <= 1 ||
    !project.ui.openChatIds.includes(chatId)
  ) {
    return doc;
  }
  return settle(
    {
      ...doc,
      projects: updateUi(doc.projects, projectId, (ui) => showOnly(ui, chatId)),
    },
    settings,
  );
};

/** Moves an open chat's column from one position to another. */
export const reorderChatColumns = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  fromIndex: number,
  toIndex: number,
): WorkspaceDocument => {
  const project = doc.projects.find((item) => item.id === projectId);
  const count = project?.ui.openChatIds.length ?? 0;
  if (
    !project ||
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= count ||
    toIndex >= count
  ) {
    return doc;
  }
  return settle(
    {
      ...doc,
      projects: updateUi(doc.projects, projectId, (ui) => {
        const openChatIds = [...ui.openChatIds];
        const [moved] = openChatIds.splice(fromIndex, 1);
        if (moved !== undefined) openChatIds.splice(toIndex, 0, moved);
        return { ...ui, openChatIds };
      }),
    },
    settings,
  );
};

/** Sets the widths of a project's chat columns; only open chats keep one. */
export const setChatColumnWidths = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  projectId: string,
  widths: Record<string, number>,
): WorkspaceDocument =>
  settle(
    {
      ...doc,
      projects: updateUi(doc.projects, projectId, (ui) => ({
        ...ui,
        chatColumnWidths: widths,
      })),
    },
    settings,
  );

/**
 * The standalone chat projects that purging `chatIds` leaves without a
 * chat: they are removed with them, and their chat folders go too.
 */
export const standaloneProjectsEmptiedBy = (
  doc: Pick<WorkspaceDocument, "chats" | "closedProjects" | "projects">,
  chatIds: ReadonlySet<string>,
): ProjectConfig[] => {
  const affected = new Set(
    doc.chats
      .filter((chat) => chatIds.has(chat.id))
      .map((chat) => chat.projectId),
  );
  const kept = new Set(
    doc.chats
      .filter((chat) => !chatIds.has(chat.id))
      .map((chat) => chat.projectId),
  );
  return [...doc.projects, ...doc.closedProjects].filter(
    (project) =>
      isStandaloneChatProject(project) &&
      affected.has(project.id) &&
      !kept.has(project.id),
  );
};

/** Purges chats and transcripts, and standalone projects that lost their last chat. */
export const removeChats = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  chatIds: Iterable<string>,
): WorkspaceRemoval => {
  const removed = new Set(chatIds);
  const removedChats = doc.chats.filter((chat) => removed.has(chat.id));
  if (removedChats.length === 0) {
    return removalBetween(doc, doc);
  }

  const messagesByChatId = { ...doc.messagesByChatId };
  const draftChatIdByProject = { ...doc.draftChatIdByProject };
  for (const chat of removedChats) {
    delete messagesByChatId[chat.id];
    if (draftChatIdByProject[chat.projectId] === chat.id) {
      draftChatIdByProject[chat.projectId] = null;
    }
  }

  const chats = doc.chats.filter((chat) => !removed.has(chat.id));
  const next = { ...doc, chats, draftChatIdByProject, messagesByChatId };
  const emptied = new Set(
    standaloneProjectsEmptiedBy(doc, removed).map((project) => project.id),
  );
  // Purge before settling so an emptied standalone project gets no new draft.
  return removalBetween(
    doc,
    settle(emptied.size ? withoutProjects(next, emptied) : next, settings),
  );
};

/** Brings soft-deleted chats back. */
export const restoreChats = (
  doc: WorkspaceDocument,
  settings: AppSettings,
  chatIds: Iterable<string>,
): WorkspaceDocument => {
  const restored = new Set(chatIds);
  return settle(
    {
      ...doc,
      chats: doc.chats.map((chat) =>
        restored.has(chat.id) ? { ...chat, deletedAt: null } : chat,
      ),
    },
    settings,
  );
};
