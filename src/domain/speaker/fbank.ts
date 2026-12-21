/**
 * Kaldi-compatible log-mel filterbank (torchaudio.compliance.kaldi.fbank defaults), the
 * input the speaker-embedding model was trained on (3D-Speaker CAM++: 80 bins, samples in
 * [-1, 1], dither 0, mean over time subtracted). Pure, unit-tested.
 *
 *   25 ms frames / 10 ms shift, snip_edges, remove DC, pre-emphasis 0.97, povey window,
 *   512-point FFT power spectrum, 80 triangular mel bins 20 Hz–Nyquist, log(max(eps, ·)).
 */

const SR = 16000;
const FRAME = 400;
const SHIFT = 160;
const NFFT = 512;
export const FBANK_BINS = 80;
const EPS = 1.1920928955078125e-7; // float32 epsilon, as Kaldi

const mel = (f: number) => 1127 * Math.log(1 + f / 700);

let cache: { window: Float64Array; banks: { first: number; w: Float64Array }[] } | null = null;

function tables() {
  if (cache) return cache;
  const window = new Float64Array(FRAME);
  for (let i = 0; i < FRAME; i++) window[i] = (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1))) ** 0.85;
  const lo = mel(20);
  const hi = mel(SR / 2);
  const delta = (hi - lo) / (FBANK_BINS + 1);
  const binHz = SR / NFFT;
  const banks: { first: number; w: Float64Array }[] = [];
  for (let m = 0; m < FBANK_BINS; m++) {
    const left = lo + m * delta;
    const center = left + delta;
    const right = center + delta;
    const w = new Float64Array(NFFT / 2);
    let first = -1;
    let last = -1;
    for (let i = 0; i < NFFT / 2; i++) {
      const x = mel(i * binHz);
      const v = Math.max(0, Math.min((x - left) / (center - left), (right - x) / (right - center)));
      w[i] = v;
      if (v > 0) {
        if (first < 0) first = i;
        last = i;
      }
    }
    banks.push({ first, w: w.slice(first, last + 1) });
  }
  cache = { window, banks };
  return cache;
}

/** In-place iterative radix-2 complex FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a] = re[a]! + tr;
        im[a] = im[a]! + ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

export function fbankFrames(nSamples: number): number {
  return nSamples < FRAME ? 0 : 1 + Math.floor((nSamples - FRAME) / SHIFT);
}

/**
 * Features of 16 kHz mono samples, row-major [frames × 80], mean over time subtracted
 * ("global-mean" in the model metadata).
 */
export function fbank(samples: Float32Array): { data: Float32Array; frames: number } {
  const { window, banks } = tables();
  const frames = fbankFrames(samples.length);
  const out = new Float32Array(frames * FBANK_BINS);
  const re = new Float64Array(NFFT);
  const im = new Float64Array(NFFT);
  const power = new Float64Array(NFFT / 2 + 1);
  for (let f = 0; f < frames; f++) {
    const off = f * SHIFT;
    let mean = 0;
    for (let i = 0; i < FRAME; i++) mean += samples[off + i]!;
    mean /= FRAME;
    re.fill(0);
    im.fill(0);
    for (let i = 0; i < FRAME; i++) re[i] = samples[off + i]! - mean;
    for (let i = FRAME - 1; i > 0; i--) re[i] = re[i]! - 0.97 * re[i - 1]!;
    re[0] = re[0]! * (1 - 0.97);
    for (let i = 0; i < FRAME; i++) re[i] = re[i]! * window[i]!;
    fft(re, im);
    for (let i = 0; i <= NFFT / 2; i++) power[i] = re[i]! * re[i]! + im[i]! * im[i]!;
    for (let m = 0; m < FBANK_BINS; m++) {
      const { first, w } = banks[m]!;
      let e = 0;
      for (let k = 0; k < w.length; k++) e += w[k]! * power[first + k]!;
      out[f * FBANK_BINS + m] = Math.log(Math.max(EPS, e));
    }
  }
  if (frames) {
    for (let m = 0; m < FBANK_BINS; m++) {
      let s = 0;
      for (let f = 0; f < frames; f++) s += out[f * FBANK_BINS + m]!;
      s /= frames;
      for (let f = 0; f < frames; f++) out[f * FBANK_BINS + m] = out[f * FBANK_BINS + m]! - s;
    }
  }
  return { data: out, frames };
}
