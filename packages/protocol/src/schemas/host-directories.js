// A request to list the folders in a folder on the Host.
import { z } from "zod";

export const hostDirectoriesRequestSchema = z.object({
  /** A folder on the host: absolute, `~`, `~/...`, or relative to home. */
  path: z.string().optional(),
});
