// A browser tool call a window runs for an agent on another Host.
import { z } from "zod";

export const browserToolCallRequestSchema = z.object({
  args: z.record(z.string(), z.unknown()).default({}),
  projectId: z.string().min(1),
  tool: z.string().min(1),
});
