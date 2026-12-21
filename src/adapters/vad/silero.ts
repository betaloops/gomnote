/**
 * Silero VAD (MIT) via onnxruntime-node (MIT).
 * Produces speech regions in seconds. Model interface v5/v6:
 * inputs  input[1, 64+512] float32, state[2,1,128] float32, sr int64
 * outputs output[1,1], stateN[2,1,128]
 */
import * as ort from "onnxruntime-node";
import type { Pcm } from "../../core/types.js";
import { probsToRegions, type SpeechRegion, type VadOptions } from "../../domain/vad/regions.js";

const WINDOW = 512; // 32 ms at 16 kHz
const CONTEXT = 64;

export interface VadResult {
  regions: SpeechRegion[];
  /** Per-window speech probability (32 ms frames) — used to pick force-cut points. */
  probs: Float32Array;
  frameSec: number;
}

/**
 * Stateful Silero over a stream: push audio as it arrives, get one probability per 32 ms
 * window. The batch runVad and the near-live worker share it, so both see the same VAD.
 */
export class SileroStream {
  private state: ort.Tensor = new ort.Tensor("float32", new Float32Array(2 * 128), [2, 1, 128]);
  private readonly sr = new ort.Tensor("int64", BigInt64Array.from([16000n]), []);
  private context = new Float32Array(CONTEXT);
  private rest = new Float32Array(0);
  /** Windows processed so far. */
  frames = 0;

  private constructor(private readonly session: ort.InferenceSession) {}

  static async create(modelPath: string): Promise<SileroStream> {
    return new SileroStream(await ort.InferenceSession.create(modelPath, { intraOpNumThreads: 1, interOpNumThreads: 1 }));
  }

  /** Probabilities of the complete windows now available. */
  async push(samples: Float32Array): Promise<Float32Array> {
    const all = new Float32Array(this.rest.length + samples.length);
    all.set(this.rest);
    all.set(samples, this.rest.length);
    const n = Math.floor(all.length / WINDOW);
    const probs = new Float32Array(n);
    for (let f = 0; f < n; f++) probs[f] = await this.window(all.subarray(f * WINDOW, (f + 1) * WINDOW));
    this.rest = all.slice(n * WINDOW);
    return probs;
  }

  /** The last partial window, zero-padded (end of stream). */
  async flush(): Promise<Float32Array> {
    if (!this.rest.length) return new Float32Array(0);
    const w = new Float32Array(WINDOW);
    w.set(this.rest);
    this.rest = new Float32Array(0);
    return Float32Array.of(await this.window(w));
  }

  private async window(w: Float32Array): Promise<number> {
    const buf = new Float32Array(CONTEXT + WINDOW);
    // context = last 64 samples of the previous window (zeros before the first one)
    buf.set(this.context, 0);
    buf.set(w, CONTEXT);
    this.context = w.slice(WINDOW - CONTEXT);
    const out = await this.session.run({ input: new ort.Tensor("float32", buf, [1, CONTEXT + WINDOW]), state: this.state, sr: this.sr });
    this.state = out.stateN as ort.Tensor;
    this.frames++;
    return (out.output!.data as Float32Array)[0]!;
  }

  async release(): Promise<void> {
    await this.session.release();
  }
}

export const VAD_FRAME_SEC = WINDOW / 16000;

export async function runVad(pcm: Pcm, modelPath: string, opt: VadOptions): Promise<VadResult> {
  const vad = await SileroStream.create(modelPath);
  try {
    const a = await vad.push(pcm.samples);
    const b = await vad.flush();
    const probs = new Float32Array(a.length + b.length);
    probs.set(a);
    probs.set(b, a.length);
    const frameSec = VAD_FRAME_SEC;
    return { regions: probsToRegions(probs, frameSec, opt, pcm.samples.length / 16000), probs, frameSec };
  } finally {
    await vad.release();
  }
}
