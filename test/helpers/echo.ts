/** Made-up sound for the echo tests: no voice, but loud and quiet like one. */
export const SR = 16000;

/** mulberry32, −0.5 to 0.5. Not a linear congruential one: those of two seeds are the same numbers, shifted. */
export function rng(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32 - 0.5;
  };
}

/** Noise in bursts of 0.1–0.4 s, silent about a third of the time. */
export function burst(r: () => number, sec: number, gain = 0.3): Float32Array {
  const out = new Float32Array(sec * SR);
  for (let i = 0; i < out.length; ) {
    const n = Math.round((0.25 + r() * 0.3) * SR);
    const g = r() < -0.17 ? 0 : gain * (0.7 + r() * 0.6);
    for (let k = i; k < Math.min(out.length, i + n); k++) out[k] = r() * g;
    i += n;
  }
  return out;
}

/** What a mic hears of `x` played `lag` samples late: the direct sound and a few reflections. */
export function room(x: Float32Array, lag: number, gain: number): Float32Array {
  const out = new Float32Array(x.length);
  for (const [d, g] of [
    [0, 1],
    [50, 0.5],
    [170, -0.35],
    [420, 0.2],
    [900, -0.1],
  ] as const)
    for (let i = lag + d; i < out.length; i++) out[i] = out[i]! + g * gain * x[i - lag - d]!;
  return out;
}

export const sum = (a: Float32Array, b: Float32Array): Float32Array => Float32Array.from(a, (x, i) => x + b[i]!);
