/** Answers of the project's server, /v1 (docs/design/pro.md). The server follows these; it may add fields, which are ignored. */
import { z } from "zod";
import type { CloudSession, CloudUser } from "../cloud.js";

const user: z.ZodType<CloudUser> = z.object({ id: z.string().min(1), email: z.string(), name: z.string(), about: z.string() });

export const cloudSessionSchema: z.ZodType<CloudSession> = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  user,
});

export const cloudUserSchema = z.object({ user });

export const cloudErrorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
