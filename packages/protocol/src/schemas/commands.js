// Request schemas: the contract with the renderer's route client
// (src/lib/api-client.ts), which takes its request types from here.
import { z } from "zod";
import { PROVIDER_IDS } from "../provider-capabilities.js";

export const commandsRequestSchema = z.object({
  force: z.boolean().optional(),
  projectPath: z.string().optional(),
  provider: z.enum(PROVIDER_IDS),
});
