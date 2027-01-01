import { z } from "zod";

export const hostControlRequestSchema = z.strictObject({
  action: z.enum(["restart", "stop"]),
  instanceId: z.uuid(),
});
