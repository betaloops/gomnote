/** Speech regions from VAD frame probabilities (adapters/vad/silero.ts runs the model). Pure. */

export interface SpeechRegion {
  start: number;
  end: number;
}

export interface VadOptions {
  threshold: number;
  /** Wait after speech ends before closing the region (config.ts vad.redemptionMs). */
  redemptionMs: number;
  minSpeechMs: number;
  speechPadMs: number;
}

/** Hysteresis + redemption (silence hangover) + min-speech drop + padding. Pure, unit-tested. */
export function probsToRegions(probs: ArrayLike<number>, frameSec: number, opt: VadOptions, totalSec: number): SpeechRegion[] {
  const on = opt.threshold;
  const off = Math.max(0.01, opt.threshold - 0.15);
  const raw: SpeechRegion[] = [];
  let inSpeech = false;
  let start = 0;
  let lastSpeech = 0;
  for (let i = 0; i < probs.length; i++) {
    const p = probs[i]!;
    const t = i * frameSec;
    if (!inSpeech && p >= on) {
      inSpeech = true;
      start = t;
      lastSpeech = t + frameSec;
    } else if (inSpeech) {
      if (p >= off) lastSpeech = t + frameSec;
      else if (t - lastSpeech >= opt.redemptionMs / 1000) {
        raw.push({ start, end: lastSpeech });
        inSpeech = false;
      }
    }
  }
  if (inSpeech) raw.push({ start, end: lastSpeech });

  const pad = opt.speechPadMs / 1000;
  const out: SpeechRegion[] = [];
  for (const r of raw) {
    if (r.end - r.start < opt.minSpeechMs / 1000) continue;
    const s = Math.max(0, r.start - pad);
    const e = Math.min(totalSec, r.end + pad);
    const prev = out[out.length - 1];
    if (prev && s <= prev.end) prev.end = Math.max(prev.end, e);
    else out.push({ start: s, end: e });
  }
  return out;
}
