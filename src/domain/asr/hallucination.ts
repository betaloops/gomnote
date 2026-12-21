/**
 * Hallucination / loop filters (known pitfall #3, #4, #6).
 * - Endless repetition is almost always "wrong language" decoding → detect it,
 *   and let the caller retry the chunk once (higher temperature, no prompt).
 * - Known Vietnamese YouTube-outro hallucinations on silence → drop.
 * - High no_speech_prob with low avg logprob → drop.
 * - A segment that is the prompt's own words (≥ 2 words, all inside the prompt) → drop ("prompt-echo"). Seen
 *   with the topic prompt: "Bàn về onboarding, KPI, SkyTalk, CSR, NPS và ETC." written as speech, in 6
 *   lab runs of 8 with a "Bàn về …" sentence, and over a chunk of real speech that was lost.
 */
import { deflateSync } from "node:zlib";
import { norm } from "../lang/normalize.js";
import type { Segment } from "../../core/types.js";

/** Normalized substrings that whisper emits on silence/music (vi + en). */
const HALLUCINATION_PHRASES = [
  "hay subscribe cho kenh",
  "ghien mi go",
  "dang ky kenh",
  // "Các bạn hãy đăng kí cho kênh lalaschool Để không bỏ lỡ …" over real speech, "kí" not "ký"; kept with
  // "hãy": "đăng ký cho kênh TikTok mới" is ordinary talk at work.
  "hay dang ki cho kenh",
  "hay dang ky cho kenh",
  "nho like va subscribe",
  "like share va subscribe",
  "like va share video",
  // Outro over the first 20s of a real meeting: "Các bạn có thể nhớ like và share video này
  // để ủng hộ kênh của mình nhé!". Kept long: "ủng hộ kênh" alone is ordinary talk at work.
  "de ung ho kenh cua minh nhe",
  "cam on cac ban da theo doi",
  "cam on cac ban da xem",
  "hen gap lai cac ban trong nhung video tiep theo",
  "de khong bo lo nhung video hap dan",
  "chao mung cac ban den voi kenh",
  "chao mung quy vi den voi bo phim",
  "co the nhan them bai hat",
  "bai hat nay trong phan binh luan",
  "phu de boi",
  "subtitles by",
  "amara org",
  "thanks for watching",
  "thank you for watching",
];

function compressionRatio(text: string): number {
  const b = Buffer.from(text, "utf8");
  if (b.length < 40) return 1;
  return b.length / deflateSync(b).length;
}

/**
 * Find a consecutive n-gram loop (n=1..8). Unigrams need ≥5 repeats, longer
 * n-grams ≥3. Returns the text with the loop collapsed to one occurrence.
 */
export function findRepetition(text: string): { looped: boolean; collapsed: string } {
  const toks = text.split(/\s+/).filter(Boolean);
  const keys = toks.map((t) => norm(t));
  for (let n = 1; n <= 8; n++) {
    const need = n === 1 ? 5 : 3;
    for (let i = 0; i + n * need <= keys.length; i++) {
      let reps = 1;
      while (
        i + (reps + 1) * n <= keys.length &&
        keys.slice(i + reps * n, i + (reps + 1) * n).join(" ") === keys.slice(i, i + n).join(" ")
      ) {
        reps++;
      }
      if (reps >= need) {
        const collapsed = [...toks.slice(0, i + n), ...toks.slice(i + reps * n)].join(" ");
        return { looped: true, collapsed };
      }
    }
  }
  return { looped: false, collapsed: text };
}

export interface FilterResult {
  kept: Segment[];
  dropped: Segment[];
  /** True if any segment looped — caller should retry the chunk. */
  looped: boolean;
}

/** Words a segment needs before it can count as an echo of the prompt (one word of it is ordinary speech). */
const ECHO_MIN_WORDS = 2;

export function filterSegments(segs: Segment[], prompt = ""): FilterResult {
  const said = ` ${norm(prompt)} `;
  const echo = (n: string) => said.trim() !== "" && n.split(" ").length >= ECHO_MIN_WORDS && said.includes(` ${n} `);
  const kept: Segment[] = [];
  const dropped: Segment[] = [];
  let looped = false;
  for (const s of segs) {
    const n = norm(s.text);
    if (!n) {
      dropped.push({ ...s, flags: [...(s.flags ?? []), "empty"] });
      continue;
    }
    if (echo(n)) {
      dropped.push({ ...s, flags: [...(s.flags ?? []), "prompt-echo"] });
      continue;
    }
    if (HALLUCINATION_PHRASES.some((p) => n.includes(p))) {
      dropped.push({ ...s, flags: [...(s.flags ?? []), "known-hallucination"] });
      continue;
    }
    // The rest of that phrase, wrapped into the next segment at 60 chars ("… không bỏ lỡ những" | "video hấp dẫn").
    const last = dropped[dropped.length - 1];
    if (last?.flags?.includes("known-hallucination") && s.start - last.end < 1 && HALLUCINATION_PHRASES.some((p) => p.includes(n))) {
      dropped.push({ ...s, flags: [...(s.flags ?? []), "known-hallucination"] });
      continue;
    }
    if ((s.noSpeechProb ?? 0) > 0.6 && (s.avgLogprob ?? 0) < -1) {
      dropped.push({ ...s, flags: [...(s.flags ?? []), "no-speech"] });
      continue;
    }
    const rep = findRepetition(s.text);
    if (rep.looped || compressionRatio(s.text) > 2.4) {
      looped = true;
      kept.push({ ...s, text: rep.collapsed, words: undefined, flags: [...(s.flags ?? []), "repetition"] });
      continue;
    }
    const prev = kept[kept.length - 1];
    const prev2 = kept[kept.length - 2];
    if (prev && prev2 && norm(prev.text) === n && norm(prev2.text) === n) {
      looped = true;
      dropped.push({ ...s, flags: [...(s.flags ?? []), "repeated-segment"] });
      continue;
    }
    kept.push(s);
  }
  return { kept, dropped, looped };
}

/**
 * Remove words duplicated by a force-cut overlap: the longest k (≤ 10) such that
 * the last k normalized words of `prev` equal the first k of `next`.
 * Returns how many leading words of `next` to drop (0 = no confident match; keep both).
 */
export function overlapWords(prev: string, next: string, maxK = 10): number {
  const a = norm(prev).split(" ").filter(Boolean);
  const b = norm(next).split(" ").filter(Boolean);
  for (let k = Math.min(maxK, a.length, b.length); k >= 1; k--) {
    if (a.slice(a.length - k).join(" ") === b.slice(0, k).join(" ")) return k;
  }
  return 0;
}
