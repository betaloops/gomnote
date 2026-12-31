/**
 * Without headphones the mic also records the speakers: their words turn up as the user's, and the user's own words
 * under them are lost. This takes them out of the mic after the meeting, with the computer's track as the reference.
 * Design: docs/design/echo.md.
 *
 * Minute by minute, because headphones come on and off and the delay moves: find the delay, see whether the echo is loud
 * enough to matter, and only then clean that minute. A meeting with headphones costs the look and nothing else.
 */
import type { Config } from "../../core/config.js";
import type { Pcm } from "../../core/types.js";
import { type Delay, echoDelay } from "../../domain/echo/delay.js";
import { cancelLinear } from "../../domain/echo/linear.js";
import { meanPower, muteEchoOnly, noiseFloor, type Range, soundRanges, toDb } from "../../domain/echo/spans.js";
import { resolveModelPath } from "../models/registry.js";
import { DtlnAec, type EchoNet } from "./dtln.js";

const SR = 16000;
const BLOCK = 60 * SR;
/** Audio before a block or a sound given to the filters to settle on, then thrown away. */
const LEAD = SR;
/** The reference goes in this much early: the measured delay is that of the strongest path, not of the first. */
const EARLY = 160;
/** Part of a block the echo's level is measured on. */
const PROBE = 15 * SR;
/** With this much sound from the computer, a block can tell by itself whether it has echo. */
const ENOUGH_SEC = 5;

export interface EchoResult {
  pcm: Pcm;
  /** Seconds of the meeting that had echo. */
  sec: number;
}

interface Block extends Range {
  delay: Delay;
}

const length = (rs: Range[]) => rs.reduce((n, r) => n + r.end - r.start, 0);
const clip = (r: Range, by: Range): Range => ({ start: Math.max(r.start, by.start), end: Math.min(r.end, by.end) });

/** The part of a block where the computer makes the most sound. */
function busiest(sound: Range[], b: Range): Range {
  let best = { start: b.start, end: Math.min(b.end, b.start + PROBE) };
  let most = -1;
  for (let s = b.start; s === b.start || s + PROBE <= b.end; s += PROBE / 3) {
    const w = { start: s, end: Math.min(b.end, s + PROBE) };
    const n = length(sound.map((r) => clip(r, w)).filter((r) => r.end > r.start));
    if (n > most) [best, most] = [w, n];
  }
  return best;
}

/** The reference of a range, on the mic's clock. */
function reference(ref: Float32Array, r: Range, lag: number): Float32Array {
  const out = new Float32Array(r.end - r.start);
  const from = r.start - (lag - EARLY);
  for (let i = 0; i < out.length; i++) out[i] = ref[from + i] ?? 0;
  return out;
}

/** How loud the echo is in a block (dBFS while the computer makes a sound): what the linear filter can take away. */
function echoLevel(mic: Float32Array, ref: Float32Array, sound: Range[], b: Range, lag: number): number {
  const w = busiest(sound, b);
  const part = mic.subarray(w.start, w.end);
  const far = reference(ref, w, lag);
  const left = cancelLinear(part, far);
  const echo = Float32Array.from(part, (x, i) => x - left[i]!);
  const on = soundRanges(far, { beforeSec: 0, afterSec: 0 });
  return toDb(on.reduce((s, r) => s + meanPower(echo, r) * (r.end - r.start), 0) / Math.max(1, length(on)));
}

/**
 * The blocks where the speakers are loud enough in the mic to be taken for the user. A block with only a few words from
 * the computer cannot tell by itself (a filter fits anything that short): it goes with the nearest one that can.
 */
export function echoBlocks(mic: Float32Array, ref: Float32Array, o: Config["echo"], log: (m: string) => void = () => {}): Block[] {
  const n = Math.min(mic.length, ref.length);
  const sound = soundRanges(ref, { beforeSec: 0, afterSec: 0 });
  const quiet: Range[] = [];
  const decided: { b: Range; delay: Delay; echo: boolean }[] = [];
  for (let start = 0; start < n; ) {
    const b = { start, end: n - start < 1.5 * BLOCK ? n : start + BLOCK }; // no short one at the end
    start = b.end;
    const sec = length(sound.map((r) => clip(r, b)).filter((r) => r.end > r.start)) / SR;
    if (sec < ENOUGH_SEC) {
      if (sec > 0) quiet.push(b);
      continue;
    }
    const delay = echoDelay(mic.subarray(b.start, b.end), ref.subarray(b.start, b.end));
    const level = delay.peak >= o.minPeak ? echoLevel(mic, ref, sound, b, delay.lag) : null;
    const noise = noiseFloor(mic.subarray(b.start, b.end));
    decided.push({ b, delay, echo: level !== null && level >= noise + o.aboveNoiseDb });
    log(
      `echo: from ${Math.round(b.start / SR)}s: ` +
        (level === null ? "none" : `${Math.round(delay.lag / 16)} ms late, ${level.toFixed(0)} dB over ${noise.toFixed(0)} dB of noise`) +
        ` (peak ${delay.peak.toFixed(1)})`,
    );
  }
  const out: Block[] = decided.filter((d) => d.echo).map((d) => ({ ...d.b, delay: d.delay }));
  if (!out.length) return [];
  for (const b of quiet) {
    const near = decided.reduce((x, y) => (Math.abs(y.b.start - b.start) < Math.abs(x.b.start - b.start) ? y : x));
    if (near.echo) out.push({ ...b, delay: near.delay });
  }
  return out.sort((x, y) => x.start - y.start);
}

/** One block without its echo; only where the computer made a sound is anything changed. */
async function cleanBlock(mic: Float32Array, ref: Float32Array, b: Block, net: EchoNet, o: Config["echo"]): Promise<Float32Array> {
  const wide = { start: Math.max(0, b.start - LEAD), end: b.end };
  const raw = mic.subarray(wide.start, wide.end);
  const far = reference(ref, wide, b.delay.lag);
  const linear = cancelLinear(raw, far);
  const out = raw.slice();
  for (const r of soundRanges(far)) {
    const from = Math.max(0, r.start - LEAD);
    const y = await net.clean(linear.subarray(from, r.end), far.subarray(from, r.end));
    out.set(y.subarray(r.start - from), r.start);
  }
  muteEchoOnly(raw, out, o.cutDb);
  return out.subarray(b.start - wide.start);
}

export interface EchoOptions {
  log?: (m: string) => void;
  /** Minutes cleaned, of those that need it. */
  onProgress?: (done: number, total: number) => void;
  /** Tests: the net without its model files. */
  net?: () => Promise<EchoNet>;
}

/** The mic without the sound of the speakers, or null when there is none worth removing. The recording is not touched. */
export async function cancelEcho(cfg: Config, mic: Pcm, them: Pcm, opt: EchoOptions = {}): Promise<EchoResult | null> {
  const o = cfg.echo;
  const blocks = echoBlocks(mic.samples, them.samples, o, opt.log);
  if (!blocks.length) return null;
  const file = (id: string) => resolveModelPath(id, cfg.paths.modelsDir);
  const net = await (opt.net ?? (() => DtlnAec.create(file("dtln-aec-1"), file("dtln-aec-2"))))();
  try {
    const samples = mic.samples.slice();
    for (const [i, b] of blocks.entries()) {
      opt.onProgress?.(i, blocks.length);
      samples.set(await cleanBlock(mic.samples, them.samples, b, net, o), b.start);
    }
    opt.onProgress?.(blocks.length, blocks.length);
    return { pcm: { ...mic, samples }, sec: length(blocks) / SR };
  } finally {
    await net.release();
  }
}
