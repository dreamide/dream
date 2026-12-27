// Keep the last accepted catalog across disconnects. Never diff against an absent catalog.

import type { UIMessage } from "ai";
import { type ApiClient, apiClient } from "@/lib/api-client";
import type { ChatConfig, PersistedIdeState, ProjectConfig } from "@/types/ide";
import {
  type CatalogConflict,
  type CatalogState,
  createCatalogSync,
} from "./catalog-sync";

type CatalogRoutes = Pick<
  ApiClient,
  "catalogChanges" | "saveCatalogTranscript"
>;

export interface CatalogBaselinesDependencies {
  /** The catalog routes of the Host. */
  routesFor: () => CatalogRoutes;
  /** A host refused projects it already has at their paths. */
  onConflicts: (conflicts: CatalogConflict[]) => void;
}

export const createCatalogBaselines = ({
  onConflicts,
  routesFor,
}: CatalogBaselinesDependencies) => {
  let link = createCatalogSync({ api: routesFor(), onConflicts });
  let loaded = false;
  const sync = () => link;
  return {
    sync,
    hasBaseline: () => loaded,
    adopt(from: CatalogState, hostChats?: readonly unknown[]) {
      const local = from;
      // Restoring a project may create an empty chat that the host never saw.
      const received = new Set(
        hostChats?.map((chat) => (chat as { id?: string } | null)?.id),
      );
      sync().reset(
        hostChats
          ? {
              ...local,
              chats: local.chats.filter((chat) => received.has(chat.id)),
            }
          : local,
      );
      loaded = true;
    },

    /** This client forgets the Host: its baseline and its link go. */
    forget() {
      loaded = false;
      link = createCatalogSync({ api: routesFor(), onConflicts });
    },

    /**
     * Sends each host with a baseline what changed in its part of the
     * store. `live` is the store's unencoded state, which decides what was
     * removed; `encoded` what deserves saving. A host without a baseline is
     * left alone.
     */
    push(
      encoded: Pick<PersistedIdeState, "chats" | "closedProjects" | "projects">,
      live: CatalogState,
    ) {
      if (loaded)
        void link.push(live, {
          projects: encoded.projects,
          closedProjects: encoded.closedProjects,
          chats: encoded.chats as ChatConfig[],
        });
    },
    saveTranscript: (
      chatId: string,
      messages: UIMessage[],
      mergeOnly = false,
    ) => sync().saveTranscript(chatId, messages, mergeOnly),

    /** Makes sure `chat` exists on its project's host before a turn starts. */
    ensureChat: (project: ProjectConfig, chat: ChatConfig) =>
      sync().ensureChat(project, chat),

    /**
     * Makes sure `project` exists on its host before the host is asked
     * about it by id (a Hub API call).
     */
    ensureProject: (project: ProjectConfig) => sync().ensureChat(project, null),
  };
};

export type CatalogBaselines = ReturnType<typeof createCatalogBaselines>;

/** Default catalog routes bound to the shared route client. */
export const createDefaultCatalogRoutes =
  (): CatalogBaselinesDependencies["routesFor"] => () => ({
    catalogChanges: (changes, options) =>
      apiClient.catalogChanges(changes, { ...options }),
    saveCatalogTranscript: (payload, options) =>
      apiClient.saveCatalogTranscript(payload, { ...options }),
  });
