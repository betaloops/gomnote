/** Answers of the project's server, /v1 (docs/design/pro.md). The server follows these; it may add fields, which are ignored. */
import { z } from "zod";
import type { CloudSession, CloudUser, Entitlements, SyncOverview } from "../cloud.js";

const user: z.ZodType<CloudUser> = z.object({ id: z.string().min(1), email: z.string(), name: z.string(), about: z.string() });

const entitlements: z.ZodType<Entitlements> = z.object({
  features: z.array(z.object({ id: z.string(), until: z.iso.datetime().nullable() })),
});

export const cloudSessionSchema: z.ZodType<CloudSession> = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  user,
  entitlements,
});

export const cloudUserSchema = z.object({ user });

export const syncOverviewSchema: z.ZodType<SyncOverview> = z.object({
  workspaceId: z.string().min(1),
  epoch: z.string().min(1).nullable(),
  keys: z
    .object({ account: z.string(), workspace: z.array(z.object({ version: z.number().int(), wrapped: z.string() })).min(1) })
    .nullable(),
  devices: z.array(z.object({ id: z.string(), name: z.string(), lastSeen: z.string(), current: z.boolean() })),
});

export const cloudErrorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
