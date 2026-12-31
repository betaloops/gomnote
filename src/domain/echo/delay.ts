/**
 * How late the computer's sound arrives in the mic: GCC-PHAT (cross-correlation with every frequency weighted
 * the same). A room, a Bluetooth speaker and the aligner's 150 ms tolerance (domain/recorder/aligner.ts) all add to it.
 * Without echo the two tracks share nothing and no lag stands out. Pure, unit-tested.
 */
import { Fft } from "./fft.js";

const SR = 16000;
const N = 16384; // ~1 s
const HOP = N / 2;
/** Lags looked at, both ways (samples): 0.5 s. */
const MAX_LAG = 8000;
/** Speech band used (Hz). Lower is hum, higher is lost in the call's codec. */
const BAND = [200, 5000] as const;
/** Windows where the computer is quieter than this (mean square) say nothing. */
const MIN_POWER = 1e-6;

export interface Delay {
  /** Samples the mic is behind the computer's track. */
  lag: number;
  /** Height of the peak over the rest of the lags (RMS). Unrelated tracks stay around 4–5. */
  peak: number;
}

let tools: { fft: Fft; window: Float64Array } | null = null;

export function echoDelay(mic: Float32Array, ref: Float32Array): Delay {
  tools ??= { fft: new Fft(N), window: Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)) };
  const { fft, window } = tools;
  const [lo, hi] = BAND.map((hz) => Math.round((hz * N) / SR)) as [number, number];
  const cr = new Float64Array(N);
  const ci = new Float64Array(N);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  for (let o = 0; o + N <= Math.min(mic.length, ref.length); o += HOP) {
    let power = 0;
    for (let k = 0; k < N; k++) {
      re[k] = mic[o + k]! * window[k]!;
      im[k] = ref[o + k]! * window[k]!;
      power += im[k]! * im[k]!;
    }
    if (power / N < MIN_POWER) continue;
    // Two real signals in one complex FFT: mic in the real part, ref in the imaginary one.
    fft.run(re, im);
    for (let k = lo; k <= hi; k++) {
      const j = N - k;
      const mr = (re[k]! + re[j]!) / 2;
      const mi = (im[k]! - im[j]!) / 2;
      const rr = (im[k]! + im[j]!) / 2;
      const ri = (re[j]! - re[k]!) / 2;
      const xr = mr * rr + mi * ri;
      const xi = mi * rr - mr * ri;
      const m = Math.hypot(xr, xi) + 1e-12;
      cr[k] = cr[k]! + xr / m;
      ci[k] = ci[k]! + xi / m;
      cr[j] = cr[k]!;
      ci[j] = -ci[k]!;
    }
  }
  fft.run(cr, ci, true);
  let best = 0;
  let lag = 0;
  let sum = 0;
  for (let l = -MAX_LAG; l < MAX_LAG; l++) {
    const v = Math.abs(cr[(l + N) % N]!);
    sum += v * v;
    if (v > best) {
      best = v;
      lag = l;
    }
  }
  return { lag, peak: sum > 0 ? best / Math.sqrt(sum / (2 * MAX_LAG)) : 0 };
}
