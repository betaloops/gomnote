/**
 * Speaker embedding ("voiceprint") via onnxruntime-node: 3D-Speaker CAM++ (Apache-2.0),
 * ONNX export by sherpa-onnx. Input fbank [1, T, 80]; output one 192-dim vector, returned
 * L2-normalised so cosine similarity is a dot product.
 *
 * Small (28 MB) and CPU-only: runs after whisper is unloaded, before the LLM. It never
 * coexists with either in a way that matters for the 16 GB budget.
 */
import * as ort from "onnxruntime-node";
import { FBANK_BINS, fbank } from "../../domain/speaker/fbank.js";
import { l2norm } from "../../domain/speaker/vector.js";

export class SpeakerEmbedder {
  private constructor(
    private readonly session: ort.InferenceSession,
    private readonly input: string,
    private readonly output: string,
  ) {}

  static async create(modelPath: string): Promise<SpeakerEmbedder> {
    const s = await ort.InferenceSession.create(modelPath, { intraOpNumThreads: 2, interOpNumThreads: 1 });
    return new SpeakerEmbedder(s, s.inputNames[0]!, s.outputNames[0]!);
  }

  /** Embedding of 16 kHz mono samples (≥ 0.5 s for anything meaningful). */
  async embed(samples: Float32Array): Promise<Float32Array> {
    const { data, frames } = fbank(samples);
    if (!frames) throw new Error("speaker embed: audio too short");
    const out = await this.session.run({ [this.input]: new ort.Tensor("float32", data, [1, frames, FBANK_BINS]) });
    return l2norm(out[this.output]!.data as Float32Array);
  }

  async release(): Promise<void> {
    await this.session.release();
  }
}
