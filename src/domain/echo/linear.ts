/**
 * The linear part of the echo: how the room turns what the speakers play into what the mic hears, learned as a
 * filter and subtracted. Partitioned-block frequency-domain Kalman filter (Enzner & Vary 2006): its step size
 * follows from its own uncertainty, so it holds still by itself while the user talks over the echo.
 * What a small loudspeaker distorts is not linear and stays: adapters/echo/dtln.ts takes that.
 * Pure, unit-tested.
 */
import { Fft } from "./fft.js";
import { meanPower } from "./spans.js";

/** Samples per block (16 ms). */
const M = 256;
/** Partitions: the filter covers M × P samples = 192 ms of room. Even: they are updated in pairs. */
const P = 12;
/** How fast the echo path may change from block to block. */
const A = 0.9995;
/** Mean square of a block in which the speakers play nothing. */
const SILENT = 1e-9;

const N = 2 * M;
const BINS = M + 1;

/**
 * `mic` without the echo of `ref` (same clock, ref a little early). `passes` 2: the filter learns from the whole
 * clip first, so its beginning is as clean as its end. We have the whole recording, unlike a call.
 */
export function cancelLinear(mic: Float32Array, ref: Float32Array, passes = 2): Float32Array {
  const fft = new Fft(N);
  const rows = (fill = 0) => Array.from({ length: P }, () => new Float64Array(BINS).fill(fill));
  const [xr, xi, wr, wi] = [rows(), rows(), rows(), rows()];
  /** Uncertainty of each filter weight. */
  const c = rows(1);
  const bins = () => new Float64Array(BINS);
  const [yr, yi, er, ei, den] = [bins(), bins(), bins(), bins(), bins()];
  /** Steps of two partitions at a time. */
  const [gr, gi] = [
    [bins(), bins()],
    [bins(), bins()],
  ];
  /** Power of what is left: the user and the noise. */
  const noise = bins().fill(1e-3);
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const toTime = (r: Float64Array, i: Float64Array) => {
    for (let k = 0; k < BINS; k++) {
      re[k] = r[k]!;
      im[k] = i[k]!;
      if (k && k < M) {
        re[N - k] = r[k]!;
        im[N - k] = -i[k]!;
      }
    }
    im[0] = 0;
    im[M] = 0;
    fft.run(re, im, true);
  };

  /**
   * Add the steps to partitions p and p + 1. Only the first half in time is filter; the rest is the circular part
   * of the FFT and is cut. Both are real in time, so one complex FFT does the two.
   */
  const addSteps = (p: number) => {
    const [ar, ai, br, bi] = [gr[0]!, gi[0]!, gr[1]!, gi[1]!];
    for (let k = 0; k < BINS; k++) {
      const edge = k === 0 || k === M;
      const [x, y] = edge ? [0, 0] : [ai[k]!, bi[k]!];
      re[k] = ar[k]! - y;
      im[k] = x + br[k]!;
      if (edge) continue;
      re[N - k] = ar[k]! + y;
      im[N - k] = br[k]! - x;
    }
    fft.run(re, im, true);
    re.fill(0, M);
    im.fill(0, M);
    fft.run(re, im);
    for (let k = 0; k < BINS; k++) {
      const j = (N - k) % N;
      const [r, i, r2, i2] = [wr[p]!, wi[p]!, wr[p + 1]!, wi[p + 1]!];
      r[k] = A * (r[k]! + (re[k]! + re[j]!) / 2);
      i[k] = A * (i[k]! + (im[k]! - im[j]!) / 2);
      r2[k] = A * (r2[k]! + (im[k]! + im[j]!) / 2);
      i2[k] = A * (i2[k]! + (re[j]! - re[k]!) / 2);
    }
  };

  const out = mic.slice();
  const blocks = Math.floor(Math.min(mic.length, ref.length) / M);
  for (let pass = 0; pass < passes; pass++) {
    for (const row of [...xr, ...xi]) row.fill(0);
    let head = 0;
    let quiet = 0;
    for (let b = 0; b < blocks; b++) {
      // The newest block of the speakers' signal takes the place of the oldest.
      head = (head + P - 1) % P;
      for (let i = 0; i < N; i++) {
        const j = (b - 1) * M + i;
        re[i] = j >= 0 ? ref[j]! : 0;
        im[i] = 0;
      }
      fft.run(re, im);
      xr[head]!.set(re.subarray(0, BINS));
      xi[head]!.set(im.subarray(0, BINS));

      // Echo as the filter expects it, and what the mic has beyond it.
      yr.fill(0);
      yi.fill(0);
      for (let p = 0; p < P; p++) {
        const [ar, ai, br, bi] = [xr[(head + p) % P]!, xi[(head + p) % P]!, wr[p]!, wi[p]!];
        for (let k = 0; k < BINS; k++) {
          yr[k] = yr[k]! + ar[k]! * br[k]! - ai[k]! * bi[k]!;
          yi[k] = yi[k]! + ar[k]! * bi[k]! + ai[k]! * br[k]!;
        }
      }
      toTime(yr, yi);
      for (let i = 0; i < M; i++) {
        const e = mic[b * M + i]! - re[M + i]!;
        out[b * M + i] = e;
        re[i] = 0;
        re[M + i] = e;
      }
      im.fill(0);
      fft.run(re, im);
      er.set(re.subarray(0, BINS));
      ei.set(im.subarray(0, BINS));

      // Nothing played for the length of the filter: nothing to learn from.
      quiet = meanPower(ref, { start: b * M, end: (b + 1) * M }) < SILENT ? quiet + 1 : 0;
      if (quiet > P) continue;

      // Kalman update of every partition.
      den.fill(0);
      for (let p = 0; p < P; p++) {
        const [ar, ai, u] = [xr[(head + p) % P]!, xi[(head + p) % P]!, c[p]!];
        for (let k = 0; k < BINS; k++) den[k] = den[k]! + (ar[k]! ** 2 + ai[k]! ** 2) * u[k]!;
      }
      for (let k = 0; k < BINS; k++) noise[k] = 0.8 * noise[k]! + 0.2 * (er[k]! ** 2 + ei[k]! ** 2);
      for (let p = 0; p < P; p++) {
        const [ar, ai, u, br, bi] = [xr[(head + p) % P]!, xi[(head + p) % P]!, c[p]!, wr[p]!, wi[p]!];
        const [sr, si] = [gr[p % 2]!, gi[p % 2]!];
        for (let k = 0; k < BINS; k++) {
          const mu = u[k]! / (den[k]! + 2 * noise[k]! + 1e-9);
          sr[k] = mu * (ar[k]! * er[k]! + ai[k]! * ei[k]!);
          si[k] = mu * (ar[k]! * ei[k]! - ai[k]! * er[k]!);
          const learned = 1 - 0.5 * mu * (ar[k]! ** 2 + ai[k]! ** 2);
          u[k] = A * A * learned * u[k]! + (1 - A * A) * (br[k]! ** 2 + bi[k]! ** 2) + 1e-10;
        }
        if (p % 2) addSteps(p - 1);
      }
    }
  }
  return out;
}
