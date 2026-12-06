// Requests to make a new Project's folder, and to give a standalone chat's
// Project a folder the user names.
import { z } from "zod";
import { isBuiltInKind, isProjectKind } from "../project-kinds.js";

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
