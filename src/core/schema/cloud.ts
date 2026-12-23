/** Answers of the project's server, /v1 (docs/design/pro.md). The server follows these; it may add fields, which are ignored. */
import { z } from "zod";
import type { CloudSession } from "../cloud.js";

export const cloudSessionSchema: z.ZodType<CloudSession> = z.object({
  refreshToken: z.string().min(1),
  user: z.object({ id: z.string().min(1), email: z.string(), name: z.string() }),
});

export const cloudErrorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
