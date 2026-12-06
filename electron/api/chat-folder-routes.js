// `POST /api/chat-folders`: creates the chat folder of a new standalone
// project on this host (host/chat-folders.js).
// `POST /api/chat-folders/convert`: turns a standalone chat's Project into an
// ordinary one in a folder the user names, moving its chat folder there.
// `POST /api/project-folders`: creates the Managed folder of a new Project of
// a client's kind (host/managed-folders.js).
import path from "node:path";
import { z } from "zod";
import {
  ChatFolderError,
  createChatFolder,
  moveChatFolder,
} from "../host/chat-folders.js";
import {
  createKindFolder,
  ManagedFolderError,
} from "../host/managed-folders.js";
import { HOST_ROUTES } from "../shared/host-routes.js";
import { normalizeProjectPathKey } from "../shared/persisted-state-codec.js";
import { isBuiltInKind, isProjectKind } from "../shared/project-kinds.js";
import { moveCheckpointStore } from "./checkpoints/service.js";
import { handleJsonRoute, RouteError } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

export const chatFolderCreateRequestSchema = z.object({
  /** The new Project's id; its start names the folder. */
  projectId: z
    .string()
    .regex(/^[A-Za-z0-9-]{8,}$/, "projectId must be a Project id."),
});

export const kindFolderCreateRequestSchema = z.object({
  /** The new Project's id; its start names the folder. */
  projectId: z
    .string()
    .regex(/^[A-Za-z0-9-]{8,}$/, "projectId must be a Project id."),
  /** A client's kind; `chat` and `bot` have folders of their own. */
  kind: z
    .string()
    .refine(
      (kind) => isProjectKind(kind) && !isBuiltInKind(kind),
      "Expected a Project kind of a client's own.",
    ),
  /** The Project's name, whose slug starts the folder's name. */
  name: z.string().max(200).optional(),
  /** Seed files: a relative path inside the folder, and its text. */
  files: z.record(z.string(), z.string()).optional(),
});

export const chatFolderConvertRequestSchema = z.object({
  /** The standalone chat's Project. */
  projectId: z.string().min(1),
  /** Where its folder goes: a new folder, absolute or `~/...` on the host. */
  destination: z.string().trim().min(1),
});

/**
 * A Project the catalog lists as a standalone chat's. Rows saved before Bots
 * have a `standalone` record with no kind: they are chats too.
 * @param {any} project
 */
const isStandaloneChatRow = (project) =>
  project?.standalone !== null &&
  typeof project?.standalone === "object" &&
  (project.standalone.kind === "chat" || project.standalone.kind === undefined);

/**
 * Turns the standalone chat Project `projectId` into an ordinary Project in
 * `destination`: refused while any of its chats has a turn (starting ones
 * included) or waits on an approval, or when the destination is taken
 * (moveChatFolder) or another Project names it. The folder moves first and
 * the catalog row follows; only once the catalog has it is the move
 * finished, and if the catalog does not take it the folder moves back, so a
 * failure leaves both as they were. Every client, the asking one included,
 * hears of the change from the catalog, so a window that lost the answer
 * still sees it. The Project's checkpoints follow its folder.
 * @param {{ projectId: string, destination: string }} request
 * @param {{
 *   catalog: { list: () => Promise<any>, applyChanges: (changes: object) => Promise<{ projectIds?: string[] } | undefined> },
 *   busyChatIds?: () => string[],
 *   home?: string,
 *   owner?: string | null,
 *   move?: Parameters<typeof moveChatFolder>[2]["move"],
 *   moveCheckpoints?: (from: string, to: string) => Promise<unknown>,
 * }} options
 */
export async function convertChatFolder(
  { projectId, destination },
  {
    catalog,
    busyChatIds = () => [],
    home,
    owner,
    move,
    moveCheckpoints = moveCheckpointStore,
  },
) {
  const listing = await catalog.list();
  const project = listing.projects.find((item) => item.id === projectId);
  if (!isStandaloneChatRow(project)) {
    throw new RouteError("That chat is not a standalone chat.", 404);
  }
  const working = new Set([
    ...busyChatIds(),
    ...(listing.runningChatIds ?? []),
    ...(listing.awaitingApprovalChatIds ?? []),
  ]);
  if (
    listing.chats.some(
      (chat) => chat.projectId === projectId && working.has(chat.id),
    )
  ) {
    throw new RouteError(
      "The chat is still working. Try again when its turn has ended.",
      409,
    );
  }
  const moved = await moveChatFolder(project.path, destination, {
    home,
    move,
    owner,
  });
  const claimant = listing.projects.find(
    (item) =>
      item.id !== projectId &&
      normalizeProjectPathKey(item.path) ===
        normalizeProjectPathKey(moved.path),
  );
  const converted = {
    ...project,
    name: path.basename(moved.path),
    path: moved.path,
    standalone: null,
  };
  let applied = false;
  try {
    if (!claimant) {
      const result = await catalog.applyChanges({ projects: [converted] });
      applied = Boolean(result?.projectIds?.includes(projectId));
    }
  } catch (error) {
    await undo(moved, project.path);
    throw error;
  }
  if (!applied) {
    await undo(moved, project.path);
    throw new RouteError(`Another project already uses ${moved.path}.`, 409);
  }
  await moved.commit();
  await moveCheckpoints(project.path, moved.path).catch((error) => {
    console.warn(`Unable to move the checkpoints of ${project.path}.`, error);
  });
  return { path: moved.path, project: converted };
}

/** Moves a folder back after the catalog refused it; reported, not thrown. */
const undo = (moved, original) =>
  moved.moveBack().catch((error) => {
    console.warn(`Unable to move ${moved.path} back to ${original}.`, error);
  });

/**
 * @param {import("hono").Hono} app
 * @param {{
 *   catalog?: Parameters<typeof convertChatFolder>[1]["catalog"],
 *   busyChatIds?: () => string[],
 *   home?: string,
 *   owner?: string | null,
 *   findGitTopLevel?: (folder: string) => Promise<string | null>,
 *   move?: Parameters<typeof convertChatFolder>[1]["move"],
 *   moveCheckpoints?: Parameters<typeof convertChatFolder>[1]["moveCheckpoints"],
 * }} [options]
 */
export function registerChatFolderRoutes(app, options = {}) {
  registerRoute(app, HOST_ROUTES.createChatFolder, (c) =>
    handleJsonRoute(
      c,
      chatFolderCreateRequestSchema,
      async ({ projectId }) => {
        try {
          return await createChatFolder({ ...options, projectId });
        } catch (error) {
          if (error instanceof ChatFolderError) {
            throw new RouteError(error.message, 409);
          }
          throw error;
        }
      },
      { errorMessage: "Unable to create a chat folder." },
    ),
  );

  registerRoute(app, HOST_ROUTES.createKindFolder, (c) =>
    handleJsonRoute(
      c,
      kindFolderCreateRequestSchema,
      async (request) => {
        try {
          return await createKindFolder({
            ...request,
            findGitTopLevel: options.findGitTopLevel,
            home: options.home,
            owner: options.owner,
          });
        } catch (error) {
          if (error instanceof ManagedFolderError) {
            throw new RouteError(
              error.message,
              error.code === "exists" || error.code === "inside-git"
                ? 409
                : 400,
            );
          }
          throw error;
        }
      },
      { errorMessage: "Unable to create the project's folder." },
    ),
  );

  const { catalog } = options;
  if (!catalog) return;
  registerRoute(app, HOST_ROUTES.convertChatFolder, (c) =>
    handleJsonRoute(
      c,
      chatFolderConvertRequestSchema,
      async (request) => {
        try {
          return await convertChatFolder(request, {
            busyChatIds: options.busyChatIds,
            catalog,
            home: options.home,
            move: options.move,
            moveCheckpoints: options.moveCheckpoints,
            owner: options.owner,
          });
        } catch (error) {
          if (error instanceof ChatFolderError) {
            throw new RouteError(
              error.message,
              error.code === "not-chat-folder" ? 404 : 409,
            );
          }
          throw error;
        }
      },
      { errorMessage: "Unable to turn the chat into a project." },
    ),
  );
}
