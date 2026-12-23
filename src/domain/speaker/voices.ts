/**
 * Voice store: names the user gave to voices, as speaker-embedding centroids.
 *
 *   ~/Library/Application Support/gomnote/data/voices.json   (0600)
 *
 * Only vectors and names, never audio. A voiceprint is biometric data: it leaves the
 * machine only encrypted, for the user's other computers and once they turn sync on (docs/design/sync.md), is never
 * logged into the dataset, and every voice can be deleted.
 *
 * The store changes only when the user names a speaker. An automatic match never feeds
 * back into it, so one wrong match cannot drag a voice towards somebody else.
 * Pure, unit-tested; reading and writing the file: adapters/storage/voices.ts.
 */
import crypto from "node:crypto";
import { cosine, l2norm } from "./vector.js";
import type { Voice, VoiceStore } from "../../core/data.js";

export function emptyStore(model: string): VoiceStore {
  return { version: 1, model, voices: [] };
}

export function normalizeName(name: string): string {
  return name.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, 60);
}

/** Two contacts must not have names that are the same here. */
export const nameKey = (name: string) => normalizeName(name).toLocaleLowerCase("vi");

function findVoiceByName(store: VoiceStore, name: string): Voice | undefined {
  return store.voices.find((v) => nameKey(v.name) === nameKey(name));
}

/** Seconds of one meeting counted when merging into an existing voice: no single meeting dominates. */
const MAX_MEETING_SEC = 120;

/**
 * Name a voice. An existing name absorbs the new centroid (weighted by speech seconds),
 * so naming the same person again across meetings makes the voice more robust.
 */
export function enroll(store: VoiceStore, name: string, centroid: ArrayLike<number>, sec: number, now = new Date()): Voice {
  const n = normalizeName(name);
  if (!n) throw new Error("empty name");
  const w = Math.min(sec, MAX_MEETING_SEC);
  const existing = findVoiceByName(store, n);
  if (existing) {
    const mixed = new Float32Array(centroid.length);
    for (let i = 0; i < mixed.length; i++) mixed[i] = existing.centroid[i]! * existing.sec + centroid[i]! * w;
    existing.centroid = Array.from(l2norm(mixed));
    existing.sec += w;
    existing.updatedAt = now.toISOString();
    return existing;
  }
  const v: Voice = {
    id: crypto.randomUUID(),
    name: n,
    centroid: Array.from(l2norm(Float32Array.from(centroid))),
    sec: w,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
  store.voices.push(v);
  return v;
}

export function deleteVoice(store: VoiceStore, id: string): boolean {
  const before = store.voices.length;
  store.voices = store.voices.filter((v) => v.id !== id);
  return store.voices.length !== before;
}

export function normalizeTitle(title: string): string {
  return title.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, 80);
}

export type EditVoiceResult = { ok: true; voice: Voice; renamedFrom: string | null } | { ok: false; error: "missing" | "empty" | "taken" };

/**
 * Edit a contact (Danh bạ): its name and title. The voice itself (centroid) does not change. A name another
 * contact has (case ignored) is refused: `enroll` merges by name, so two contacts must never share one.
 */
export function editVoice(store: VoiceStore, id: string, patch: { name?: string; title?: string }): EditVoiceResult {
  const v = store.voices.find((x) => x.id === id);
  if (!v) return { ok: false, error: "missing" };
  let renamedFrom: string | null = null;
  if (patch.name !== undefined) {
    const n = normalizeName(patch.name);
    if (!n) return { ok: false, error: "empty" };
    if (store.voices.some((x) => x.id !== id && nameKey(x.name) === nameKey(n))) return { ok: false, error: "taken" };
    if (n !== v.name) {
      renamedFrom = v.name;
      v.name = n;
    }
  }
  if (patch.title !== undefined) {
    const t = normalizeTitle(patch.title);
    if (t) v.title = t;
    else delete v.title;
  }
  return { ok: true, voice: v, renamedFrom };
}

export interface VoiceMatch {
  voice: Voice | null;
  similarity: number | null;
}

/**
 * One-to-one matching of a meeting's speaker centroids to known voices: the most similar
 * (speaker, voice) pair first, each voice used at most once. Below `threshold` → unknown.
 * Measured on the 17-min sample (each half clustered separately): same person 0.90–0.97,
 * different people ≤ 0.56.
 */
export function matchVoices(centroids: ArrayLike<number>[], voices: Voice[], threshold: number): VoiceMatch[] {
  const pairs: { s: number; v: number; sim: number }[] = [];
  centroids.forEach((c, s) => {
    voices.forEach((voice, v) => {
      pairs.push({ s, v, sim: cosine(c, voice.centroid) });
    });
  });
  // Unmatched speakers report their closest voice (shown in the UI, useful to tune the threshold).
  const out: VoiceMatch[] = centroids.map((_, s) => {
    const best = Math.max(...pairs.filter((p) => p.s === s).map((p) => p.sim));
    return { voice: null, similarity: Number.isFinite(best) ? best : null };
  });
  pairs.sort((a, b) => b.sim - a.sim);
  const usedS = new Set<number>();
  const usedV = new Set<number>();
  for (const p of pairs) {
    if (p.sim < threshold) break;
    if (usedS.has(p.s) || usedV.has(p.v)) continue;
    usedS.add(p.s);
    usedV.add(p.v);
    out[p.s] = { voice: voices[p.v]!, similarity: p.sim };
  }
  return out;
}
