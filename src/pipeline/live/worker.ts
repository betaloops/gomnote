/**
 * Near-live worker (`cli live --session <dir>`), started by the app next to a recording.
 *
 *   me.opus / them.opus (growing, 1 page/s) → OpusTailDecoder → SileroStream → planLive
 *   → transcribeChunk (same code as batch) → live.jsonl + stdout lines for the app
 *
 * Tầng 3 (lexicon) is applied to what the app shows, not to live.jsonl: the file stays raw
 * whisper output so the post-meeting pipeline (which runs tầng 3 itself) and the dataset's
 * `raw` stage see the same text as without near-live.
 *
 * Transcript appears 40–60 s after speech (chunks are 25–30 s, cut at VAD boundaries).
 * Latency per chunk = done − captured, captured = part start + chunk end (the recorder's
 * `ms` is anchored to the wall clock). The LatencyValve turns near-live off when the machine
 * cannot keep up (whisper is unloaded, the skipped time is transcribed after the meeting) and
 * back on after 10 quiet minutes.
 *
 * Segments of the "them" track get a tentative name when a saved voice is clear (adapters/speaker/live.ts,
 * app only, like tầng 3).
 *
 * Whisper is loaded through the RAM gate: if another model holds the slot or memory is short,
 * the worker degrades instead of loading. SIGTERM: stop whisper, exit; the chunk in flight is
 * left to the post-meeting pipeline.
 */
import { asrEngineDef, createAsrEngine, describeAsr } from "../../adapters/asr/engine.js";
import type { AsrEngine, AsrEngineId } from "../../core/asr.js";
import type { LiveMode, LiveEvent, LiveOptions } from "../../core/live.js";
import type { RecorderTrack } from "../../core/recorder.js";
import { transcribeChunk } from "../transcribe.js";
import { OpusTailDecoder } from "../../adapters/audio/opus-tail.js";
import type { Config } from "../../core/config.js";
import { RamError } from "../../core/errors.js";
import { resolveModelPath } from "../../adapters/models/registry.js";
import { TRACKS } from "../../adapters/recorder/session.js";
import { partFile, readSession } from "../../adapters/storage/sessions.js";
import type { Segment } from "../../core/types.js";
import { renderChunk, type Chunk } from "../../domain/vad/chunker.js";
import { SileroStream, VAD_FRAME_SEC } from "../../adapters/vad/silero.js";
import { planLive } from "../../domain/live/plan.js";
import { partOffsetMs } from "../../domain/recorder/parts.js";
import { LiveTerms } from "./terms.js";
import { appendLive, type LiveLine } from "./store.js";
import { LatencyValve } from "../../domain/live/valve.js";
import { sleep } from "./sleep.js";
import { LiveVoiceTagger } from "../../adapters/speaker/live.js";

const RATE = 16000;

interface TrackState {
  track: RecorderTrack;
  tail: OpusTailDecoder;
  vad: SileroStream;
  probs: number[];
  /** Decoded audio kept from bufStartSec on (track time). */
  buf: Float32Array;
  bufStartSec: number;
  committedSec: number;
  prev?: Segment;
}

interface Job {
  ts: TrackState;
  chunk: Chunk;
  audio: Float32Array;
  capturedAt: number;
}

/** A live transcription that replaces near-live chunks while recording (real-time streaming), with runLive's signature. */
export type LiveRunner = typeof runLive;

/**
 * Real-time runner of each engine whose definition says it streams (adapters/asr/engine.ts `realtime`). Loaded on
 * demand: a near-live recording never loads them.
 */
const REALTIME: Partial<Record<AsrEngineId, () => Promise<LiveRunner>>> = {
  soniox: async () => (await import("./soniox-rt.js")).runSonioxLive,
};

export async function runLive(
  cfg: Config,
  dir: string,
  o: LiveOptions,
  emit: (e: LiveEvent) => void,
  log: (m: string) => void,
  signal: AbortSignal,
): Promise<void> {
  // An engine that streams while recording (adapters/asr/engine.ts `realtime`) replaces the near-live chunks below.
  const realtime = asrEngineDef(cfg).realtime?.(cfg) ? REALTIME[cfg.asr.engine] : undefined;
  if (realtime) return (await realtime())(cfg, dir, o, emit, log, signal);
  const meta = readSession(dir);
  const part = o.part ?? Math.max(...meta.parts.map((p) => p.n));
  const partInfo = meta.parts.find((p) => p.n === part);
  if (!partInfo) throw new Error(`live: no part ${part} in ${dir}`);
  // Meeting time of this part's t=0 (join puts it there too).
  const partStartEpoch = partInfo.startEpochMs;
  const offsetSec = partOffsetMs(meta.parts, part) / 1000;
  // Tags picked while recording reach the next chunk (prompt) and what the app shows (lexicon).
  const terms = new LiveTerms(cfg, dir, log);
  const vadModel = resolveModelPath("silero-vad", cfg.paths.modelsDir);
  const valve = new LatencyValve({ thresholdMs: o.thresholdMs ?? 180_000, recoverMs: o.recoverMs ?? 600_000 });
  const plan = { vad: cfg.vad, chunk: cfg.chunk, flushSilenceSec: o.flushSilenceSec ?? 8 };
  const voices = await LiveVoiceTagger.create(cfg, offsetSec, log);

  const tracks: TrackState[] = [];
  for (const track of TRACKS) {
    tracks.push({
      track,
      tail: new OpusTailDecoder(partFile(dir, track, part)),
      vad: await SileroStream.create(vadModel),
      probs: [],
      buf: new Float32Array(0),
      bufStartSec: 0,
      committedSec: 0,
    });
  }

  let engine: AsrEngine | null = null;
  let loaded = false;
  const queue: Job[] = [];
  let inFlight: Job | null = null;
  let index = 0;
  let lastLagSample = 0;

  const record = (l: LiveLine) => appendLive(dir, l);
  const recordPrompt = () => record({ t: "prompt", at: Date.now(), prompt: terms.prompt, used: terms.used });
  const asr = describeAsr(cfg);
  const setState = (mode: LiveMode, reason: string, latencyMs?: number) => {
    const recoversAt = mode === "degraded" ? Date.now() + valve.recoversInMs(Date.now()) : undefined;
    record({ t: "state", mode, reason, at: Date.now(), latencyMs, recoversAt });
    emit({ t: "state", mode, reason, latencyMs, recoversAt, asr });
    log(`live: ${mode} (${reason})`);
  };

  const unload = async () => {
    if (engine && loaded) await engine.stop();
    loaded = false;
  };

  const degrade = async (reason: string, latencyMs?: number) => {
    if (valve.mode !== "degraded") valve.degrade(Date.now());
    queue.length = 0;
    setState("degraded", reason, latencyMs);
    await unload(); // give whisper's RAM back while the meeting goes on
  };

  const ensureEngine = async (): Promise<boolean> => {
    if (loaded) return true;
    try {
      engine ??= await createAsrEngine(cfg, { terms: cfg.asr.usePrompt ? terms.sessionTerms : [] });
      await engine.start();
      loaded = true;
      log(`live: ${engine.label} ${asr.cloud ? "connected" : "loaded"}`);
      return true;
    } catch (e) {
      const ram = e instanceof RamError;
      log(`live: cannot ${asr.cloud ? "connect to" : "load"} ${asr.name}: ${(e as Error).message}`);
      valve.degrade(Date.now());
      await degrade(ram ? `ram: ${(e as Error).message}` : `engine: ${(e as Error).message.split("\n")[0]}`);
      return false;
    }
  };

  /** Decode new audio, run VAD, plan chunks. Degraded: plan anyway (boundaries stay at silences), send nothing. */
  const readTracks = async () => {
    for (const ts of tracks) {
      const pcm = ts.tail.read();
      if (pcm.length) {
        const merged = new Float32Array(ts.buf.length + pcm.length);
        merged.set(ts.buf);
        merged.set(pcm, ts.buf.length);
        ts.buf = merged;
        for (const p of await ts.vad.push(pcm)) ts.probs.push(p);
        await voices?.push(ts.track, pcm);
      }
      const r = planLive(ts.probs, VAD_FRAME_SEC, ts.committedSec, plan);
      for (const chunk of r.chunks) {
        const end = chunk.pieces[chunk.pieces.length - 1]!.srcEnd;
        if (valve.mode === "near-live") {
          queue.push({
            ts,
            chunk: { ...chunk, index: index++ },
            audio: renderChunk(ts.buf, chunk, RATE, ts.bufStartSec),
            capturedAt: partStartEpoch + end * 1000,
          });
        }
      }
      ts.committedSec = r.committedSec;
      // Keep only what a future chunk can still need.
      const keepFrom = Math.max(ts.bufStartSec, ts.committedSec - 2);
      const drop = Math.floor((keepFrom - ts.bufStartSec) * RATE);
      if (drop > RATE * 10) {
        ts.buf = ts.buf.slice(drop);
        ts.bufStartSec += drop / RATE;
      }
    }
  };

  const transcribeLoop = async () => {
    while (!signal.aborted) {
      const job = valve.mode === "near-live" ? queue.shift() : undefined;
      if (!job) {
        await sleep(200, signal);
        continue;
      }
      // A cloud engine holds the terms as context (Soniox async): new tags → a new engine. Whisper
      // takes them per request in the prompt, so it stays loaded.
      if (terms.refresh()) {
        recordPrompt();
        if (asr.cloud && engine) {
          await unload();
          engine = null;
        }
      }
      if (!(await ensureEngine())) continue;
      inFlight = job;
      try {
        const r = await transcribeChunk(job.ts.track, job.chunk, job.audio, engine!, {
          prompt: terms.prompt,
          prev: job.ts.prev,
          idPrefix: `L${part}-`,
          timeOffsetSec: offsetSec,
        });
        if (signal.aborted) break; // stopping: this chunk goes to the post-meeting pipeline
        const doneAt = Date.now();
        const latencyMs = doneAt - job.capturedAt;
        const p = job.chunk.pieces;
        record({
          t: "chunk",
          track: job.ts.track,
          part,
          start: offsetSec + p[0]!.srcStart,
          end: offsetSec + p[p.length - 1]!.srcEnd,
          capturedAt: job.capturedAt,
          doneAt,
          latencyMs,
          segments: r.kept,
          speechSec: r.speechSec,
          ...(r.retryReason ? { retry: r.retryReason } : {}),
          ...(r.kept.length ? {} : { empty: r.engineSegments ? ("filtered" as const) : ("no-output" as const) }),
          ...(r.dropped.length
            ? { dropped: r.dropped.map((d) => ({ start: d.start, end: d.end, text: d.text.slice(0, 200), flags: d.flags ?? [] })) }
            : {}),
        });
        if (!r.kept.length && r.speechSec >= 4) {
          const why = r.engineSegments
            ? `filter dropped ${r.dropped.map((d) => d.flags?.join("+")).join(", ")}`
            : "engine returned nothing";
          log(
            `live: empty chunk [${job.ts.track}] ${(offsetSec + p[0]!.srcStart).toFixed(0)}s, ${r.speechSec.toFixed(0)}s speech: ${why}${r.retryReason ? ` (retried: ${r.retryReason})` : ""}`,
          );
        }
        if (r.kept.length) job.ts.prev = r.kept[r.kept.length - 1];
        const shown = terms.lexicon ? terms.lexicon.apply(r.kept).segments : r.kept;
        emit({ t: "segments", segments: voices ? await voices.tag(shown) : shown, latencyMs });
        if (valve.sample(latencyMs, doneAt)) await degrade("latency", latencyMs);
      } catch (e) {
        if (signal.aborted) break;
        log(`live: chunk failed: ${(e as Error).message}`);
        // Already degraded (the valve unloaded whisper under this request): nothing more to do.
        if (valve.mode === "near-live") await degrade(`engine: ${(e as Error).message.split("\n")[0]}`);
        else valve.incident(Date.now());
      } finally {
        inFlight = null;
      }
    }
  };

  setState("near-live", "start");
  recordPrompt();
  const worker = transcribeLoop();
  try {
    while (!signal.aborted) {
      await readTracks();
      const now = Date.now();
      // While a chunk waits or runs, its age is a latency sample too: a stalled whisper must trip the valve.
      const oldest = (inFlight as Job | null)?.capturedAt ?? queue[0]?.capturedAt;
      if (valve.mode === "near-live" && oldest !== undefined && now - lastLagSample >= (o.lagSampleMs ?? 30_000)) {
        lastLagSample = now;
        const lag = now - oldest;
        emit({ t: "lag", latencyMs: lag });
        if (lag > (o.thresholdMs ?? 180_000) && valve.sample(lag, now)) await degrade("latency", lag);
      }
      if (valve.tick(now)) setState("near-live", "recovered");
      await sleep(o.pollMs ?? 2000, signal);
    }
  } finally {
    await worker.catch(() => {});
    await unload();
    for (const ts of tracks) {
      ts.tail.close();
      await ts.vad.release();
    }
    await voices?.release();
    log("live: stopped");
  }
}
