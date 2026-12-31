/** When the computer's side makes a sound, and where only its echo was left in the mic. Pure, unit-tested. */

const SR = 16000;

/** Sample range, end excluded. */
export interface Range {
  start: number;
  end: number;
}

/** Louder than this (dBFS, 20 ms frames) counts as sound. */
const SOUND_DB = -55;

export const toDb = (power: number): number => 10 * Math.log10(power + 1e-12);

export function meanPower(x: Float32Array, r: Range = { start: 0, end: x.length }): number {
  let s = 0;
  for (let i = r.start; i < r.end; i++) s += x[i]! ** 2;
  return r.end > r.start ? s / (r.end - r.start) : 0;
}

/** Frames of digital silence (a gap in the recording, a mic with a gate) count as this much noise (dBFS). */
const SILENCE_DB = -80;

/** The mic's own noise (dBFS): its quietest tenth. */
export function noiseFloor(x: Float32Array): number {
  const frame = SR / 50;
  const db: number[] = [];
  for (let i = 0; i + frame <= x.length; i += frame) db.push(toDb(meanPower(x, { start: i, end: i + frame })));
  db.sort((a, b) => a - b);
  return Math.max(SILENCE_DB, db[Math.floor(db.length / 10)] ?? SILENCE_DB);
}

/**
 * Where an echo can be: the computer's sound, `beforeSec` earlier to `afterSec` later (the room rings on), joined
 * where they touch.
 */
export function soundRanges(ref: Float32Array, o = { beforeSec: 0.2, afterSec: 0.8 }): Range[] {
  const frame = SR / 50;
  const out: Range[] = [];
  for (let i = 0; i < ref.length; i += frame) {
    const end = Math.min(ref.length, i + frame);
    if (toDb(meanPower(ref, { start: i, end })) < SOUND_DB) continue;
    const r = { start: Math.max(0, i - o.beforeSec * SR), end: Math.min(ref.length, end + o.afterSec * SR) };
    const last = out.at(-1);
    if (last && r.start <= last.end) last.end = r.end;
    else out.push(r);
  }
  return out;
}

/**
 * Silence where cancelling took nearly all of the sound away: only echo was there. Needed because Silero hears speech
 * in what is left however quiet it is, and whisper then writes it down. Where the user speaks, their voice stays and so
 * does the level. In place.
 */
export function muteEchoOnly(mic: Float32Array, clean: Float32Array, cutDb: number): void {
  const hop = SR / 25; // 40 ms
  const around = 2; // each step judged with its neighbours: 200 ms
  const n = Math.ceil(mic.length / hop);
  const before = new Float64Array(n);
  const after = new Float64Array(n);
  for (let i = 0; i < mic.length; i++) {
    const k = Math.floor(i / hop);
    before[k] = before[k]! + mic[i]! ** 2;
    after[k] = after[k]! + clean[i]! ** 2;
  }
  const keep = 10 ** (-cutDb / 10);
  for (let k = 0; k < n; k++) {
    let a = 0;
    let b = 0;
    for (let j = Math.max(0, k - around); j <= Math.min(n - 1, k + around); j++) {
      a += before[j]!;
      b += after[j]!;
    }
    if (b < a * keep) clean.fill(0, k * hop, (k + 1) * hop);
  }
}
