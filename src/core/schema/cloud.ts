/** Answers of the project's server, /v1 (docs/design/pro.md). The server follows these; it may add fields, which are ignored. */
import { z } from "zod";
import type { CloudModel, CloudSpeech, CloudSession, CloudUser, Entitlements, SyncChanges, SyncItem, SyncOverview } from "../cloud.js";

const user: z.ZodType<CloudUser> = z.object({ id: z.string().min(1), email: z.string(), name: z.string(), about: z.string() });

const entitlements: z.ZodType<Entitlements> = z.object({
  features: z.array(z.object({ id: z.string(), until: z.iso.datetime().nullable() })),
});

export const cloudSessionSchema: z.ZodType<CloudSession> = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  user,
  entitlements,
  trialStarted: z.object({ days: z.number().int().positive(), until: z.iso.datetime() }).optional(),
});

export const cloudUserSchema = z.object({ user });

export const syncOverviewSchema: z.ZodType<SyncOverview> = z.object({
  workspaceId: z.string().min(1),
  epoch: z.string().min(1).nullable(),
  keys: z
    .object({
      account: z.string(),
      code: z.string().default(""),
      workspace: z.array(z.object({ version: z.number().int(), wrapped: z.string() })).min(1),
    })
    .nullable(),
  devices: z.array(z.object({ id: z.string(), name: z.string(), lastSeen: z.string(), current: z.boolean() })),
});

const syncItem: z.ZodType<SyncItem> = z.object({
  id: z.string(),
  seq: z.number().int(),
  deletedAt: z.string().nullable(),
  purged: z.boolean(),
  keptBy: z.string().nullable(),
});

export const syncChangesSchema: z.ZodType<SyncChanges> = z.object({
  epoch: z.string().min(1),
  minApp: z.string(),
  items: z.array(syncItem),
  parts: z.array(
    z.object({
      item: z.string(),
      part: z.string(),
      revision: z.number().int().positive(),
      seq: z.number().int(),
      keyVersion: z.number().int(),
      size: z.number(),
      device: z.string(),
    }),
  ),
  next: z.number().int(),
  more: z.boolean(),
});

const places = z.array(z.number().int().nonnegative());
export const fetchedHeaderSchema = z.object({
  parts: z.array(z.object({ i: z.number().int().nonnegative(), size: z.number().int().nonnegative(), keyVersion: z.number().int() })),
  changed: places,
  missing: places,
  later: places,
});

export const partWrittenSchema = z.object({ revision: z.number().int().positive(), seq: z.number().int() });
export const itemChangedSchema = z.object({ item: syncItem.nullable() });

const cloudModel: z.ZodType<CloudModel> = z.object({ id: z.string().min(1), name: z.string().min(1) });
export const llmModelsSchema = z.object({ models: z.array(cloudModel) });

const word = z.object({ text: z.string(), start: z.number(), end: z.number(), p: z.number().optional() });
export const speechSchema: z.ZodType<CloudSpeech> = z.object({
  segments: z.array(
    z.object({
      start: z.number(),
      end: z.number(),
      text: z.string(),
      avgLogprob: z.number().optional(),
      noSpeechProb: z.number().optional(),
      words: z.array(word).optional(),
    }),
  ),
  repeatable: z.boolean(),
});

/** The last line of an LLM answer. Any other line only says that the model is still at work. */
export const llmLineSchema = z.discriminatedUnion("t", [
  z.object({ t: z.literal("done"), text: z.string(), stop: z.string(), model: z.string() }),
  z.object({ t: z.literal("error"), code: z.string(), message: z.string(), retry: z.boolean() }),
]);

export const cloudErrorSchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
