// Requests to the catalog routes: list it, change it a set at a time, read,
// page, search or replace a chat's transcript.
import { z } from "zod";
import { clientKindsSchema } from "./host-socket.js";

/** The header a client names itself in, so it can tell its own echo apart. */
export const CLIENT_ID_HEADER = "x-dream-client-id";

/** A JSON object (a project, chat or message the codec will repair). */
const plainObject = z.custom(
  (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value),
  "Expected an object.",
);
/** @type {z.ZodArray<z.ZodType<object>>} */
const objects = z.array(/** @type {z.ZodType<object>} */ (plainObject));

/**
 * `kinds`: the Project kinds the client shows (@dream/protocol/project-kinds.js);
 * only those Projects and their chats are listed. The kinds every
 * client released before kinds expects when omitted.
 */
export const catalogListRequestSchema = z
  .object({ kinds: clientKindsSchema.optional() })
  .passthrough();

export const catalogChangesRequestSchema = z.object({
  chats: objects.optional(),
  projects: objects.optional(),
  removedChatIds: z.array(z.string().min(1)).optional(),
  removedProjectIds: z.array(z.string().min(1)).optional(),
});

export const catalogTranscriptRequestSchema = z.object({
  chatId: z.string().min(1),
});
export const htmlDocumentRequestSchema = catalogTranscriptRequestSchema.extend({
  attachmentId: z.uuidv4(),
});
export const catalogTranscriptPageSchema =
  catalogTranscriptRequestSchema.extend({
    before: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  });

export const catalogTranscriptSaveRequestSchema = z.object({
  chatId: z.string().min(1),
  messages: objects,
  mergeOnly: z.boolean().optional(),
});

export const catalogSearchRequestSchema = z.object({
  limit: z.number().int().min(1).max(200).optional(),
  query: z.string().trim().min(1).max(200),
});
