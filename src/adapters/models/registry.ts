/**
 * Model registry + license whitelist.
 *
 * Models are NEVER shipped in the installer; they are downloaded at runtime
 * from the publisher and verified by SHA-256. Any model whose license is not
 * on the whitelist is refused, including custom ones loaded via a manifest.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable, Transform } from "node:stream";
import { t } from "../../core/i18n/index.js";
import { HttpError } from "../../core/errors.js";
import { replaceFile } from "../storage/replace.js";

const ALLOWED_MODEL_LICENSES = ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "CC-BY-4.0"] as const;

export interface ModelEntry {
  id: string;
  /** Shown in the app (Cài đặt → Model AI, model pickers). Not translated: product names. */
  name: string;
  kind: "whisper" | "vad" | "llm" | "speaker";
  file: string;
  url: string;
  sha256: string;
  bytes: number;
  license: string;
  source: string;
  /** whisper.cpp DTW alignment-heads preset: accurate per-word times (splitAtGaps). */
  dtw?: string;
  /** Suggested choice of its kind (the config default). */
  recommended?: true;
  /** Superseded, kept for comparisons; the app labels it "old version". */
  legacy?: true;
  /** Needed by every run whatever is chosen (VAD, speaker embedding): the app never deletes it. */
  required?: true;
  /** llm: KV cache bytes per context token (f16): 2 × layers × kv_heads × head_dim × 2. For the RAM gate. */
  kvBytesPerToken?: number;
}

// whisper ggml weights: converted by the whisper.cpp project from OpenAI's
// MIT-licensed Whisper weights. Hashes are the HF LFS oids (= SHA-256).
const HF = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

export const MODELS: ModelEntry[] = [
  {
    id: "large-v3",
    name: "Whisper Large v3",
    recommended: true,
    dtw: "large.v3",
    kind: "whisper",
    file: "ggml-large-v3.bin",
    url: `${HF}/ggml-large-v3.bin`,
    sha256: "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2",
    bytes: 3095033483,
    license: "MIT",
    source: "OpenAI Whisper (MIT), ggml conversion by whisper.cpp",
  },
  {
    id: "large-v3-turbo",
    name: "Whisper Large v3 Turbo",
    dtw: "large.v3.turbo",
    kind: "whisper",
    file: "ggml-large-v3-turbo.bin",
    url: `${HF}/ggml-large-v3-turbo.bin`,
    sha256: "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69",
    bytes: 1624555275,
    license: "MIT",
    source: "OpenAI Whisper (MIT), ggml conversion by whisper.cpp",
  },
  {
    id: "small",
    name: "Whisper Small",
    dtw: "small",
    kind: "whisper",
    file: "ggml-small.bin",
    url: `${HF}/ggml-small.bin`,
    sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
    bytes: 487601967,
    license: "MIT",
    source: "OpenAI Whisper (MIT), ggml conversion by whisper.cpp",
  },
  {
    // Local LLM (llm.provider "local"): tầng 4 + summary.
    // Hybrid 8 × (3 DeltaNet + 1 gated attention): only 8 of 32 layers hold a KV cache,
    // so 32 KiB/token against Qwen3-8B's 144 KiB (16k ctx: 0.5 GB instead of 2.25 GB).
    // Total need 6.3 GiB vs 7.4 GiB — on 16 GB that is the difference between fitting
    // next to a browser and swapping (adapters/llm/llama-local/rate.ts). Qwen publishes no GGUF at this size.
    // Pinned to a repo commit so the file behind the URL cannot change.
    id: "qwen3.5-9b",
    name: "Qwen3.5 9B",
    recommended: true,
    kind: "llm",
    file: "Qwen3.5-9B-Q4_K_M.gguf",
    url: "https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/3885219b6810b007914f3a7950a8d1b469d598a5/Qwen3.5-9B-Q4_K_M.gguf",
    sha256: "03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8",
    bytes: 5680522464,
    kvBytesPerToken: 2 * 8 * 4 * 256 * 2, // 8 attention layers of 32, 4 KV heads, head_dim 256 → 16k ctx ≈ 0.5 GB
    license: "Apache-2.0",
    source:
      "Qwen3.5-9B by Alibaba Qwen (Apache-2.0; LICENSE file in the HF repo read 2026-12-07), " +
      "Q4_K_M GGUF by Unsloth AI (repo card license apache-2.0, base_model Qwen/Qwen3.5-9B, read 2026-12-07)",
  },
  {
    id: "silero-vad",
    name: "Silero VAD",
    required: true,
    kind: "vad",
    file: "silero_vad.onnx",
    url: "https://github.com/snakers4/silero-vad/raw/v6.3/src/silero_vad/data/silero_vad.onnx",
    sha256: "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
    bytes: 2204103,
    license: "MIT",
    source: "Silero VAD v6.3 (MIT)",
  },
  {
    // Speaker embedding for diarization + voice naming (speaker/). Trained by Alibaba
    // 3D-Speaker on a large Chinese+English set; license read from the ModelScope API
    // (iic/speech_campplus_sv_zh_en_16k-common_advanced: "Apache License 2.0") on 2026-11-28.
    // ONNX export (fbank [N,T,80] → 192-dim) by sherpa-onnx (Apache-2.0).
    id: "campplus",
    name: "CAM++ (speaker voices)",
    required: true,
    kind: "speaker",
    file: "3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx",
    sha256: "53cab20ba8f2eb2f6e2d89ecc18e88ef3222169b61b4419cbc13666744a4574b",
    bytes: 28281165,
    license: "Apache-2.0",
    source: "3D-Speaker CAM++ zh-en common advanced (Apache-2.0), ONNX by sherpa-onnx",
  },
];

export function assertLicenseAllowed(entry: Pick<ModelEntry, "id" | "license">): void {
  if (!(ALLOWED_MODEL_LICENSES as readonly string[]).includes(entry.license)) {
    throw new Error(
      `Model "${entry.id}" has license "${entry.license}", which is not in the whitelist ` + `(${ALLOWED_MODEL_LICENSES.join(", ")}).`,
    );
  }
}

for (const m of MODELS) assertLicenseAllowed(m);

export function findModel(id: string): ModelEntry | undefined {
  return MODELS.find((m) => m.id === id);
}

/**
 * Resolve a model reference to a file path. A registry id maps into modelsDir.
 * A path is accepted only with a sibling `<file>.license.json` manifest
 * ({ "license": "...", "source": "..." }) so custom/Pro models go through the
 * same whitelist.
 */
export function resolveModelPath(ref: string, modelsDir: string): string {
  const entry = findModel(ref);
  if (entry) {
    const p = path.join(modelsDir, entry.file);
    if (!fs.existsSync(p)) {
      throw new Error(`Model "${ref}" not downloaded. Run: npm run cli -- models pull ${ref}`);
    }
    return p;
  }
  const p = path.resolve(ref);
  if (!fs.existsSync(p)) throw new Error(`Model not found: ${ref}`);
  const manifest = `${p}.license.json`;
  if (!fs.existsSync(manifest)) {
    throw new Error(`Custom model ${p} needs a license manifest at ${manifest}.`);
  }
  const { license } = JSON.parse(fs.readFileSync(manifest, "utf8")) as { license: string };
  assertLicenseAllowed({ id: p, license });
  return p;
}

/**
 * DTW alignment-heads preset for a model reference: the registry's, or "dtw" in the license
 * manifest of a custom model (e.g. a fine-tune of large-v2 → "large.v2"). Without it whisper
 * runs without DTW (coarser word times, flash attention on) and benchmarks are not comparable.
 */
export function modelDtw(ref: string): string | undefined {
  const entry = findModel(ref);
  if (entry) return entry.dtw;
  const manifest = `${path.resolve(ref)}.license.json`;
  if (!fs.existsSync(manifest)) return undefined;
  const { dtw } = JSON.parse(fs.readFileSync(manifest, "utf8")) as { dtw?: unknown };
  return typeof dtw === "string" && dtw ? dtw : undefined;
}

/** Short name for logs and the UI: the registry id, or the file name of a custom model. */
export function modelLabel(ref: string): string {
  return findModel(ref) ? ref : path.basename(ref).replace(/^ggml-|\.bin$/g, "");
}

/** Display name: the registry's, or the file name of a custom model. */
export function modelName(ref: string): string {
  return findModel(ref)?.name ?? modelLabel(ref);
}

async function sha256File(p: string, hash = crypto.createHash("sha256")): Promise<crypto.Hash> {
  for await (const chunk of fs.createReadStream(p)) hash.update(chunk as Buffer);
  return hash;
}

/** Disk space left on top of a download, so the Mac is not filled to the last byte. */
const DISK_MARGIN = 500 * 1024 * 1024;

export interface PullOptions {
  log?: (m: string) => void;
  /** Bytes on disk so far (resumed part included) of `total`. Called per network chunk. */
  onProgress?: (done: number, total: number) => void;
  /** Abort keeps `<file>.part`: the next pull resumes it. */
  signal?: AbortSignal;
  fetch?: typeof fetch;
  /** Free bytes on the models' volume. Default: statfs. */
  freeBytes?: (dir: string) => number;
}

export function freeDiskBytes(dir: string): number {
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
}

const gb = (b: number) => `${(b / 1e9).toFixed(1)} GB`;

/**
 * Download a registry model into modelsDir and verify its SHA-256, hashing while it streams (no second
 * pass over gigabytes). A `.part` left by an interrupted pull is resumed with an HTTP Range request; a
 * server that ignores Range sends the whole file again. The file appears under its real name only once
 * verified, so "the file exists" means "the model is usable".
 */
export async function pullModel(id: string, modelsDir: string, o: PullOptions = {}): Promise<string> {
  const log = o.log ?? console.error;
  const entry = findModel(id);
  if (!entry) throw new Error(`Unknown model "${id}". Known: ${MODELS.map((m) => m.id).join(", ")}`);
  assertLicenseAllowed(entry);
  fs.mkdirSync(modelsDir, { recursive: true });
  const dest = path.join(modelsDir, entry.file);
  if (fs.existsSync(dest) && (await sha256File(dest)).digest("hex") === entry.sha256) {
    log(`${id}: already present and verified.`);
    return dest;
  }
  const tmp = `${dest}.part`;
  let have = fs.existsSync(tmp) ? fs.statSync(tmp).size : 0;
  if (have >= entry.bytes) {
    fs.rmSync(tmp, { force: true }); // complete but never verified (or larger): start over
    have = 0;
  }
  const free = (o.freeBytes ?? freeDiskBytes)(modelsDir);
  if (entry.bytes - have + DISK_MARGIN > free) {
    throw new Error(
      t("Not enough disk space for {model}: it needs {need} more and {free} is free.", {
        model: entry.name,
        need: gb(entry.bytes - have + DISK_MARGIN),
        free: gb(free),
      }),
    );
  }
  log(`${id}: downloading ${(entry.bytes / 1e9).toFixed(2)} GB from ${entry.url}${have ? ` (resuming at ${gb(have)})` : ""}`);
  const res = await (o.fetch ?? fetch)(entry.url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: o.signal });
  if (!res.ok || !res.body) throw new HttpError(res.status, t("Download failed: HTTP {status}", { status: res.status }));
  if (have && res.status !== 206) have = 0; // Range ignored: the body is the whole file
  const hash = have ? await sha256File(tmp) : crypto.createHash("sha256");
  let done = have;
  o.onProgress?.(done, entry.bytes);
  const count = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      done += chunk.length;
      o.onProgress?.(done, entry.bytes);
      cb(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(res.body as import("node:stream/web").ReadableStream),
    count,
    fs.createWriteStream(tmp, { flags: have ? "a" : "w" }),
    { signal: o.signal },
  );
  const got = hash.digest("hex");
  if (got !== entry.sha256) {
    fs.rmSync(tmp, { force: true });
    throw new Error(t("{model}: the downloaded file is damaged (SHA-256 mismatch). Try again.", { model: entry.name }));
  }
  replaceFile(tmp, dest);
  log(`${id}: verified → ${dest}`);
  return dest;
}
