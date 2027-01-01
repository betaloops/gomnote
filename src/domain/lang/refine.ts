/**
 * Tầng 4 — LLM correction of remaining mis-heard terms.
 *
 * Hard constraints (the LLM really wants to break them, so they are enforced
 * in code too, not just in the prompt):
 *  1. Only fix mis-heard terms. No paraphrase, no shortening, no deletion.
 *  2. Same segments, same timestamps. The LLM never sees or returns timestamps;
 *     it returns text per segment id and we validate every edit.
 *  3. Numbers, dates and negation stay as they were heard, and no word changes only in its diacritics (meaning-guard.ts).
 * Runs over overlapping windows, never the whole meeting at once.
 */
import { z } from "zod";
import { changedMarks, changedMeaning } from "./meaning-guard.js";
import { levenshtein, norm } from "./normalize.js";
import type { Effort, LLMProvider } from "../../core/llm.js";
import type { Correction, Segment } from "../../core/types.js";
import { type PromptContext, withContext } from "../prompts/context.js";
import { REFINE_SYSTEM, refineLine, refineMessage } from "../prompts/refine.js";

export { REFINE_SYSTEM } from "../prompts/refine.js";

/** What tầng 4 returns: only the EDIT segments it changed. */
export const RefineOutput = z.object({
  segments: z.array(z.object({ id: z.string(), text: z.string() })),
});

/** Validation of one LLM edit; `terms`: the meeting's terms. Exported for tests. */
export function acceptEdit(original: string, edited: string, terms: readonly string[] = []): { ok: boolean; reason?: string } {
  if (edited === original) return { ok: true };
  const a = norm(original);
  const b = norm(edited);
  if (!b) return { ok: false, reason: "emptied" };
  const lenRatio = b.length / Math.max(1, a.length);
  if (lenRatio < 0.8 || lenRatio > 1.35) return { ok: false, reason: `length ratio ${lenRatio.toFixed(2)}` };
  const wa = a.split(" ").length;
  const wb = b.split(" ").length;
  // A fix like "cam pên" → "campaign" removes a word; a large word-count drop means deletion.
  if (wb < wa * 0.85 - 1 || wb > wa * 1.15 + 1) return { ok: false, reason: `word count ${wa}→${wb}` };
  const d = levenshtein(a, b);
  if (d / Math.max(1, a.length) > 0.3) return { ok: false, reason: `edit ratio ${(d / a.length).toFixed(2)}` };
  const meaning = changedMeaning(original, edited);
  if (meaning) return { ok: false, reason: `changes a ${meaning}` };
  const marks = changedMarks(original, edited, terms);
  if (marks) return { ok: false, reason: `changes only diacritics: ${marks.from}→${marks.to}` };
  return { ok: true };
}

/** Word-level diff summary of an accepted edit (for the dataset / report). */
function diffSpan(a: string, b: string): { from: string; to: string } {
  const wa = a.split(/\s+/);
  const wb = b.split(/\s+/);
  let i = 0;
  while (i < wa.length && i < wb.length && wa[i] === wb[i]) i++;
  let j = 0;
  while (j < wa.length - i && j < wb.length - i && wa[wa.length - 1 - j] === wb[wb.length - 1 - j]) j++;
  return { from: wa.slice(i, wa.length - j).join(" "), to: wb.slice(i, wb.length - j).join(" ") };
}

export async function refine(
  segments: Segment[],
  llm: LLMProvider,
  o: {
    window: number;
    context: number;
    effort: Effort;
    sessionTerms: string[];
    system?: string;
    /** Who the user is and what the meeting is about (prompts/context.ts), added to the system prompt. */
    promptContext?: PromptContext;
    /** Segments proofread of the total, after each window (pipeline-events.ts). */
    onProgress?: (done: number, total: number) => void;
  },
  log: (m: string) => void,
): Promise<{ segments: Segment[]; corrections: Correction[]; rejected: { id: string; reason: string }[] }> {
  const out = segments.map((s) => ({ ...s }));
  const corrections: Correction[] = [];
  const rejected: { id: string; reason: string }[] = [];
  let failures = 0;

  for (let start = 0; start < out.length; start += o.window) {
    const end = Math.min(out.length, start + o.window);
    const ctxA = Math.max(0, start - o.context);
    const ctxB = Math.min(out.length, end + o.context);
    const lines: string[] = [];
    for (let i = ctxA; i < ctxB; i++) {
      const s = out[i]!;
      const tag = i < start || i >= end ? "CONTEXT" : "EDIT";
      lines.push(refineLine(tag, s.id, s.text));
    }
    const user = refineMessage(o.sessionTerms, lines);

    let result: z.infer<typeof RefineOutput>;
    try {
      result = await llm.json({
        system: withContext(o.system?.trim() || REFINE_SYSTEM, o.promptContext),
        user,
        schema: RefineOutput,
        effort: o.effort,
      });
      failures = 0;
    } catch (e) {
      log(`tầng 4: window ${start}-${end} failed (${(e as Error).message}); keeping tầng 3 text`);
      if (++failures >= 2) {
        log("tầng 4: 2 consecutive failures, skipping the rest");
        break;
      }
      continue;
    }
    const byId = new Map(result.segments.map((s) => [s.id, s.text]));
    for (let i = start; i < end; i++) {
      const s = out[i]!;
      const edited = byId.get(s.id);
      if (edited === undefined) continue; // missing → keep original
      const t = edited.trim();
      if (t === s.text) continue;
      const v = acceptEdit(s.text, t, o.sessionTerms);
      if (!v.ok) {
        rejected.push({ id: s.id, reason: v.reason! });
        continue;
      }
      corrections.push({ segmentId: s.id, layer: 4, ...diffSpan(s.text, t) });
      out[i] = { ...s, text: t };
    }
    log(`tầng 4: ${end}/${out.length} segments`);
    o.onProgress?.(end, out.length);
  }
  return { segments: out, corrections, rejected };
}
