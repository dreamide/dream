/**
 * Keeps the store and the local host's catalog in step.
 *
 * The store holds projects, chats and loaded transcripts as before; the host
 * owns them. On every save the store's state is compared with what the host
 * last confirmed (the baseline) and only the difference is sent, as one
 * change set. Upserts come from the encoded state (what deserves saving);
 * removals are only ids this client synced before that have since left the
 * live store, so a draft another client created, which this client's
 * encoder drops, is never deleted by it. Change sets and transcript saves
 * share one queue, so a chat reaches the host before its transcript.
 *
 * Changes made elsewhere arrive as catalog events and are applied to the
 * store by the caller; `remember` records them in the baseline so they are
 * not sent back.
 */

import {
  chatToRow,
  projectToCatalogRow,
} from "@dream/protocol/catalog-entries.js";
import type { CatalogChangesResponse } from "@dream/protocol/types/catalog.js";
import type { UIMessage } from "ai";
import type { ApiClient } from "@/lib/api-client";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import type { FolderProblem } from "./project-folder";

type CatalogRoutes = Pick<
  ApiClient,
  "catalogChanges" | "saveCatalogTranscript"
>;

export interface CatalogState {
  projects: ProjectConfig[];
  closedProjects: ProjectConfig[];
  chats: ChatConfig[];
}

export interface CatalogChangeSet {
  projects: ProjectConfig[];
  removedProjectIds: string[];
  chats: ChatConfig[];
  removedChatIds: string[];
}

/**
 * A row's key, worked out once per object: store rows are never changed in
 * place, so an object that was keyed before has the same key now, and a
 * save compares only the rows that are new objects since the last one.
 */
const keyedOnce = <T extends object>(key: (row: T) => string) => {
  const keys = new WeakMap<T, string>();
  return (row: T) => {
    let value = keys.get(row);
    if (value === undefined) {
      value = key(row);
      keys.set(row, value);
    }
    return value;
  };
};

const projectKey = keyedOnce((project: ProjectConfig) =>
  JSON.stringify(projectToCatalogRow(project)),
);

const chatKey = keyedOnce((chat: ChatConfig) => {
  // The live message count changes with every saved message and is the
  // host's to compute; it does not make a chat worth re-sending.
  const { metadata, ...row } = chatToRow(chat);
  const { messageCount: _count, ...rest } = metadata as Record<string, unknown>;
  return JSON.stringify({ ...row, metadata: rest });
});

const isEmpty = (changes: CatalogChangeSet) =>
  changes.projects.length === 0 &&
  changes.chats.length === 0 &&
  changes.removedProjectIds.length === 0 &&
  changes.removedChatIds.length === 0;

export type CatalogConflict = CatalogChangesResponse["conflicts"][number];

export const createCatalogSync = ({
  api,
  onConflicts,
}: {
  api: CatalogRoutes;
  /**
   * Projects the host refused because another of its projects already has
   * that path. Sending them again would be refused again; the caller
   * switches to the host's project instead.
   */
  onConflicts?: (conflicts: CatalogConflict[]) => void;
}) => {
  const syncedProjects = new Map<string, string>();
  const syncedChats = new Map<string, string>();
  // A push snapshots the store before it joins the queue. Never queue the
  // old directory behind a folder edit. Re-encode any skipped edits later.
  const folderEdits = new Map<string, { deferred: boolean }>();
  const unconfirmedFolders = new Set<string>();
  let queue: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };

  /** Records what the host now has, so it is not sent again. */
  const remember = (state: Partial<CatalogState>) => {
    for (const project of [
      ...(state.projects ?? []),
      ...(state.closedProjects ?? []),
    ]) {
      syncedProjects.set(project.id, projectKey(project));
      unconfirmedFolders.delete(project.id);
    }
    for (const chat of state.chats ?? []) {
      syncedChats.set(chat.id, chatKey(chat));
    }
  };

  const forget = ({
    projectIds = [],
    chatIds = [],
  }: {
    projectIds?: string[];
    chatIds?: string[];
  }) => {
    for (const id of projectIds) {
      syncedProjects.delete(id);
      unconfirmedFolders.delete(id);
    }
    for (const id of chatIds) syncedChats.delete(id);
  };

  /** The change set that brings the host to `encoded`. */
  const diff = (
    live: CatalogState,
    encoded: CatalogState,
  ): CatalogChangeSet => {
    const projects = [...encoded.projects, ...encoded.closedProjects].filter(
      (project) => {
        if (syncedProjects.get(project.id) === projectKey(project))
          return false;
        const edit = folderEdits.get(project.id);
        if (edit) edit.deferred = true;
        return !edit && !unconfirmedFolders.has(project.id);
      },
    );
    const chats = encoded.chats.filter(
      (chat) => syncedChats.get(chat.id) !== chatKey(chat),
    );
    const liveProjectIds = new Set(
      [...live.projects, ...live.closedProjects].map((project) => project.id),
    );
    const liveChatIds = new Set(live.chats.map((chat) => chat.id));
    return {
      chats,
      projects,
      removedChatIds: [...syncedChats.keys()].filter(
        (id) => !liveChatIds.has(id),
      ),
      removedProjectIds: [...syncedProjects.keys()].filter(
        (id) => !liveProjectIds.has(id),
      ),
    };
  };

  return {
    /** Starts over from a freshly loaded catalog. */
    reset(state: CatalogState) {
      syncedProjects.clear();
      unconfirmedFolders.clear();
      syncedChats.clear();
      remember(state);
    },

    remember,
    forget,
    // A folder edit must be accepted before the window switches directories.
    // Unlike opening a folder, a conflict must never adopt another project's id.
    async saveProjectFolder(
      id: string,
      {
        prepare,
        commit,
        recover,
        persist,
      }: {
        prepare: () => ProjectConfig | FolderProblem | null;
        commit: () => void;
        recover: () => Promise<boolean>;
        persist: () => void;
      },
    ): Promise<FolderProblem | null> {
      if (folderEdits.has(id)) return "folderBusy";
      const edit = { deferred: false };
      folderEdits.set(id, edit);
      return enqueue(async () => {
        try {
          const project = prepare();
          if (!project || typeof project === "string") return project;
          const before = syncedProjects.get(id);
          let result: CatalogChangesResponse | undefined;
          let failure: unknown;
          try {
            result = await api.catalogChanges(
              {
                projects: [project],
                chats: [],
                removedProjectIds: [],
                removedChatIds: [],
              },
              { signal: AbortSignal.timeout(30_000) },
            );
          } catch (error) {
            failure = error;
          }
          if (result?.conflicts.length) return "folderTaken";
          if (result && !result.projectIds.includes(id)) return "folderFailed";
          // A lost reply or intervening event leaves the winner unknown.
          // If the read fails too, hold autosaves until a catalog refresh
          // or explicit retry confirms the directory.
          if (!result || syncedProjects.get(id) !== before) {
            unconfirmedFolders.add(id);
            const saved = await recover();
            unconfirmedFolders.delete(id);
            if (!saved) {
              if (failure) throw failure;
              return "folderFailed";
            }
          }
          remember({ projects: [project] });
          commit();
          return null;
        } finally {
          folderEdits.delete(id);
          if (edit.deferred) persist();
        }
      });
    },

    // Explicit edits must wait behind earlier saves and receive an acknowledgement
    // before the editor closes or a first message can be sent.
    commitChanges: (changes: Partial<CatalogChangeSet>) =>
      enqueue(() => api.catalogChanges(changes)),

    /** Makes sure the host has `project`, and `chat` when given. */
    ensureChat: (project: ProjectConfig, chat: ChatConfig | null) =>
      enqueue(async () => {
        const projects = syncedProjects.has(project.id) ? [] : [project];
        // Existing drafts are edited with commitChanges. Never push a snapshot
        // captured before a provider refresh over a more recent catalog event.
        const chats = !chat || syncedChats.has(chat.id) ? [] : [chat];
        if (!projects.length && !chats.length) return;
        const result = await api.catalogChanges({
          projects,
          chats,
          removedProjectIds: [],
          removedChatIds: [],
        });
        if (result.conflicts.length)
          throw new Error("Project belongs to a different host catalog entry.");
        remember({ projects, chats });
      }),

    /** Ids the host has confirmed (the only ones a refetch may remove). */
    isSynced: (kind: "project" | "chat", id: string) =>
      (kind === "project" ? syncedProjects : syncedChats).has(id),

    /**
     * Sends what changed since the last confirmed state. The baseline moves
     * now, so the next save does not resend it; a failed send forgets the
     * entries so they are sent again.
     */
    push(live: CatalogState, encoded: CatalogState) {
      const changes = diff(live, encoded);
      if (isEmpty(changes)) return Promise.resolve(null);

      // Keep the deleted keys until the host acknowledges the request. A
      // newer upsert or remote event may already own the id when it fails.
      const removedChats = new Map(
        changes.removedChatIds.map((id) => [id, syncedChats.get(id)]),
      );
      const removedProjects = new Map(
        changes.removedProjectIds.map((id) => [id, syncedProjects.get(id)]),
      );
      remember({ chats: changes.chats, projects: changes.projects });
      forget({
        chatIds: changes.removedChatIds,
        projectIds: changes.removedProjectIds,
      });

      return enqueue(() => api.catalogChanges(changes))
        .then((result: CatalogChangesResponse) => {
          for (const conflict of result.conflicts) {
            syncedProjects.delete(conflict.id);
            console.warn(
              `Project ${conflict.id} was not saved: ${conflict.path} already belongs to project ${conflict.existingId}.`,
            );
          }
          if (result.conflicts.length > 0) onConflicts?.(result.conflicts);
          return result;
        })
        .catch((error: unknown) => {
          forget({
            chatIds: changes.chats.map((chat) => chat.id),
            projectIds: changes.projects.map((project) => project.id),
          });
          for (const [id, key] of removedChats)
            if (key !== undefined && !syncedChats.has(id))
              syncedChats.set(id, key);
          for (const [id, key] of removedProjects)
            if (key !== undefined && !syncedProjects.has(id))
              syncedProjects.set(id, key);
          console.warn("Unable to save catalog changes.", error);
          return null;
        });
    },

    /** Replaces a chat's transcript on the host, after pending changes. */
    saveTranscript: (
      chatId: string,
      messages: UIMessage[],
      mergeOnly = false,
    ) =>
      enqueue(async () => {
        const result = await api.saveCatalogTranscript({
          chatId,
          messages,
          ...(mergeOnly ? { mergeOnly } : {}),
        });
        if (!result.saved)
          throw new Error("Host did not save the branch transcript.");
        return result;
      }),
  };
};
