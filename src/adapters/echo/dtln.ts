/**
 * DTLN-aec (Westhausen & Meyer 2021, MIT, github.com/breizhn/DTLN-aec) via onnxruntime-node: two small LSTM nets that
 * remove the echo a linear filter cannot, i.e. what small loudspeakers distort. The first masks the spectrum, the second
 * works on the waveform. The smallest size (128 units): the larger ones were not better here and take far longer.
 */
import * as ort from "onnxruntime-node";
import { Fft } from "../../domain/echo/fft.js";

const LEN = 512; // 32 ms at 16 kHz
const HOP = 128;
const BINS = LEN / 2 + 1;
const UNITS = 128;
/** The answer comes this many samples late. */
const LATE = LEN - HOP;

/** Cleans a clip: the mic and what the speakers played, on the same clock. Same length out, same clock. */
export type EchoNet = { clean(mic: Float32Array, ref: Float32Array): Promise<Float32Array>; release(): Promise<void> };

const state = (): ort.Tensor => new ort.Tensor("float32", new Float32Array(2 * UNITS * 2), [1, 2, UNITS, 2]);

export class DtlnAec implements EchoNet {
  private readonly fft = new Fft(LEN);

  private constructor(
    private readonly mask: ort.InferenceSession,
    private readonly wave: ort.InferenceSession,
  ) {}

  static async create(maskPath: string, wavePath: string): Promise<DtlnAec> {
    const o = { intraOpNumThreads: 1, interOpNumThreads: 1 };
    const mask = await ort.InferenceSession.create(maskPath, o);
    return new DtlnAec(mask, await ort.InferenceSession.create(wavePath, o));
  }

  /** Both nets take (signal, state, speakers) and give (result, new state). */
  private async step(s: ort.InferenceSession, x: Float32Array, st: ort.Tensor, ref: Float32Array): Promise<[Float32Array, ort.Tensor]> {
    const [a, b, c] = s.inputNames as [string, string, string];
    const shape = [1, 1, x.length];
    const out = await s.run({ [a]: new ort.Tensor("float32", x, shape), [b]: st, [c]: new ort.Tensor("float32", ref, shape) });
    const [y, next] = s.outputNames as [string, string];
    return [out[y]!.data as Float32Array, out[next]! as ort.Tensor];
  }

  async clean(mic: Float32Array, ref: Float32Array): Promise<Float32Array> {
    const out = new Float32Array(mic.length);
    const micBuf = new Float32Array(LEN);
    const refBuf = new Float32Array(LEN);
    const tail = new Float32Array(LEN);
    const [micMag, refMag] = [new Float32Array(BINS), new Float32Array(BINS)];
    const [mr, mi] = [new Float64Array(BINS), new Float64Array(BINS)];
    const [re, im] = [new Float64Array(LEN), new Float64Array(LEN)];
    let s1 = state();
    let s2 = state();
    for (let at = 0; at < mic.length + LATE; at += HOP) {
      micBuf.copyWithin(0, HOP);
      refBuf.copyWithin(0, HOP);
      for (let i = 0; i < HOP; i++) {
        micBuf[LEN - HOP + i] = mic[at + i] ?? 0;
        refBuf[LEN - HOP + i] = ref[at + i] ?? 0;
      }
      // Two real signals in one complex FFT.
      for (let i = 0; i < LEN; i++) {
        re[i] = micBuf[i]!;
        im[i] = refBuf[i]!;
      }
      this.fft.run(re, im);
      for (let k = 0; k < BINS; k++) {
        const j = (LEN - k) % LEN;
        mr[k] = (re[k]! + re[j]!) / 2;
        mi[k] = (im[k]! - im[j]!) / 2;
        micMag[k] = Math.hypot(mr[k]!, mi[k]!);
        refMag[k] = Math.hypot((im[k]! + im[j]!) / 2, (re[j]! - re[k]!) / 2);
      }
      const [mask, n1] = await this.step(this.mask, micMag, s1, refMag);
      s1 = n1;
      for (let k = 0; k < BINS; k++) {
        re[k] = mr[k]! * mask[k]!;
        im[k] = mi[k]! * mask[k]!;
        if (k && k < LEN / 2) {
          re[LEN - k] = re[k]!;
          im[LEN - k] = -im[k]!;
        }
      }
      this.fft.run(re, im, true);
      const [block, n2] = await this.step(this.wave, Float32Array.from(re), s2, refBuf);
      s2 = n2;
      // Overlap-add; the first HOP samples are complete now.
      tail.copyWithin(0, HOP);
      tail.fill(0, LEN - HOP);
      for (let i = 0; i < LEN; i++) tail[i] = tail[i]! + block[i]!;
      for (let i = 0; i < HOP; i++) {
        const t = at + i - LATE;
        if (t >= 0 && t < out.length) out[t] = tail[i]!;
      }
    }
    return out;
  }

  async release(): Promise<void> {
    await this.mask.release();
    await this.wave.release();
  }
}
