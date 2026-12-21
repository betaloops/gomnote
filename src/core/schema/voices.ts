/**
 * voices.json (domain/speaker/voices.ts): named voices as embedding centroids. Biometric data the user built
 * one name at a time, so a file that cannot be read is never overwritten (see `readVoiceFile`).
 */
import { z } from "zod";
import type { VoiceStore } from "../data.js";
import { migrate, parseWith, readJsonFile, type Migration } from "./data-file.js";

const VOICES_VERSION = 1;
const VOICES_MIGRATIONS: Migration[] = [];

const VoiceStoreSchema = z.looseObject({
  version: z.literal(VOICES_VERSION),
  model: z.string().min(1),
  voices: z.array(
    z.looseObject({
      id: z.string().min(1),
      name: z.string().min(1),
      title: z.string().optional(),
      centroid: z.array(z.number()).min(1),
      sec: z.number().nonnegative(),
      createdAt: z.string(),
      updatedAt: z.string(),
    }),
  ),
});

const _accepts: VoiceStore = {} as z.infer<typeof VoiceStoreSchema>;
void _accepts;

/** voices.json → the store as written (any model); null when there is no file. Invalid → DataFileError. */
export function readVoiceFile(file: string): VoiceStore | null {
  let raw: unknown;
  try {
    raw = readJsonFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  return parseWith(VoiceStoreSchema, migrate(raw, VOICES_VERSION, VOICES_MIGRATIONS, file), file) as VoiceStore;
}
