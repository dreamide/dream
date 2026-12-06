// A person's answer to a tool approval.
import { z } from "zod";

export const toolApprovalResponseSchema = z.object({
  chatId: z.string().min(1).optional(),
  approved: z.boolean(),
  id: z.string().min(1),
  reason: z.string().nullable().optional(),
  scope: z.enum(["once", "session"]).default("once"),
});
