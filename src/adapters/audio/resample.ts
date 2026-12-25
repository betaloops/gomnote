/**
 * Change of sample rate, block by block (an hour at 48 kHz never sits in memory whole). For Windows, where nothing does it for
 * us as `afconvert` does on macOS (decode.ts).
 *
 * Polyphase filter: every output sample is a weighted sum of the input around it, with a sinc cut below half the lower of the two
 * rates (Kaiser window), so what the new rate cannot hold is filtered out instead of folding back as noise.
 */

/** Zero crossings of the sinc on each side: more = steeper filter, slower. */
const CROSSINGS = 16;
/** Pass band as a part of half the lower rate; the rest is the filter's slope. */
const PASS = 0.91;
const KAISER_BETA = 8;

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

/** Modified Bessel function of order 0 (Kaiser window). */
function bessel0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; term > sum * 1e-12; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

export class Resampler {
  /** Output sample n is at input position n·down/up. */
  private readonly up: number;
  private readonly down: number;
  /** Input samples used on each side of a position. */
  private readonly half: number;
  /** One filter of 2·half weights per position between two input samples. */
  private readonly filters: Float32Array[];
  /** Input not used up yet; `buf[0]` is `half - 1` samples before the next output's position at first (silence before the start). */
  private buf: Float32Array;
  /** Next output: first input sample of its filter (index in `buf`), and its place between two samples. */
  private at = 0;
  private phase = 0;
  private got = 0;
  private made = 0;

  constructor(from: number, to: number) {
    if (!(Number.isInteger(from) && Number.isInteger(to) && from > 0 && to > 0)) throw new Error(`bad sample rate: ${from} → ${to}`);
    const g = gcd(from, to);
    this.up = to / g;
    this.down = from / g;
    const cut = PASS * Math.min(1, to / from);
    this.half = Math.ceil(CROSSINGS / cut);
    this.buf = new Float32Array(this.half - 1);
    const norm = bessel0(KAISER_BETA);
    this.filters = Array.from({ length: this.up }, (_, p) => {
      const w = new Float64Array(2 * this.half);
      let sum = 0;
      for (let k = 0; k < w.length; k++) {
        const x = k - (this.half - 1) - p / this.up;
        const r = x / this.half;
        const window = r * r < 1 ? bessel0(KAISER_BETA * Math.sqrt(1 - r * r)) / norm : 0;
        const y = Math.PI * cut * x;
        w[k] = window * (y === 0 ? 1 : Math.sin(y) / y);
        sum += w[k]!;
      }
      return Float32Array.from(w, (v) => v / sum); // the level stays the same
    });
  }

  /** Samples in all once `n` input samples have been given. */
  static length(n: number, from: number, to: number): number {
    return Math.ceil((n * to) / from);
  }

  push(x: Float32Array): Float32Array {
    this.got += x.length;
    return this.run(x);
  }

  /** What is left, once the input is over. */
  end(): Float32Array {
    const total = Math.ceil((this.got * this.up) / this.down);
    return this.run(new Float32Array(this.half + 1)).subarray(0, total - (this.made - this.last));
  }

  /** Samples made by the last `run`. */
  private last = 0;

  private run(x: Float32Array): Float32Array {
    const buf = new Float32Array(this.buf.length + x.length);
    buf.set(this.buf);
    buf.set(x, this.buf.length);
    const taps = 2 * this.half;
    const out = new Float32Array(Math.max(0, Math.ceil(((buf.length - this.at) * this.up) / this.down) + 1));
    let n = 0;
    let { at, phase } = this;
    while (at + taps <= buf.length) {
      const f = this.filters[phase]!;
      let s = 0;
      for (let k = 0; k < taps; k++) s += f[k]! * buf[at + k]!;
      out[n++] = s;
      phase += this.down;
      while (phase >= this.up) {
        phase -= this.up;
        at++;
      }
    }
    const used = Math.min(at, buf.length);
    this.buf = buf.slice(used);
    this.at = at - used;
    this.phase = phase;
    this.last = n;
    this.made += n;
    return out.subarray(0, n);
  }
}
