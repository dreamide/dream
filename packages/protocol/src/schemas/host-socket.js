// The host socket's ticket request.
import { z } from "zod";
import { isClientKind } from "../project-kinds.js";

/** The Project kinds a client shows: kinds, and `folder` for none. */
export const clientKindsSchema = z
  .array(z.string().refine(isClientKind, "Expected a Project kind."))
  .max(100);

export const hostSocketTicketRequestSchema = z
  .object({ kinds: clientKindsSchema.optional() })
  .passthrough();
