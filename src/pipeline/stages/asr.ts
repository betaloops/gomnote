/**
 * Tầng 2: the ASR engine, behind its HTTP interface. The engine lives only inside this phase: it is
 * stopped in `finally` (a local model's RAM is back) before any later stage runs (ADR 0006, docs/decisions/0006-ram-sequential.md).
 */
import path from "node:path";
import { describeAsr } from "../../adapters/asr/engine.js";
import type { AsrEngine } from "../../core/asr.js";
import { timed, type RunContext } from "../stage.js";

export async function asrPhase(ctx: RunContext): Promise<void> {
  const { cfg, input, log, emit, deps } = ctx;
  const info = describeAsr(cfg);
  const vadModel = deps.vadModel(cfg);
  const engine = await deps.createAsrEngine(cfg, { terms: cfg.asr.usePrompt ? ctx.sessionTerms : [] });
  ctx.asrLabel = engine.label;
  log(`asr: ${engine.label}`);
  try {
    // Near-live may have done all of it: load the model only when a chunk actually needs it.
    if (!input.live) await timed(ctx, "asr_load", () => engine.start());
    let loaded = !input.live;
    const asr: AsrEngine = {
      label: engine.label,
      get deterministic() {
        return engine.deterministic;
      },
      wordTimes: engine.wordTimes,
      start: () => engine.start(),
      stop: () => engine.stop(),
      transcribe: async (wav, req) => {
        if (!loaded) {
          loaded = true;
          await timed(ctx, "asr_load", () => engine.start());
        }
        return engine.transcribe(wav, req);
      },
    };
    for (const { track, file } of input.tracks) {
      const ready = track === "me" ? ctx.mic : null;
      const pcm = ready ?? (await timed(ctx, `decode_${track}`, () => deps.loadAudio(file)));
      ctx.durationSec = Math.max(ctx.durationSec, pcm.samples.length / 16000);
      if (track !== "me" && cfg.speakers.enabled) ctx.multi.push({ track, pcm });
      ctx.dataset?.addAudio(file, `${track}${path.extname(file)}`, cfg.dataset.copyAudio);
      // What near-live heard in the mic had the speakers in it: the cleaned mic is transcribed whole.
      const live = track === "me" && ctx.echo === "removed" ? undefined : input.live?.[track];
      const r = await timed(ctx, `asr_${track}`, () =>
        deps.transcribeTrack(
          track,
          pcm,
          asr,
          {
            vadModel,
            vad: cfg.vad,
            chunk: cfg.chunk,
            prompt: ctx.prompt,
            covered: live?.covered,
            onProgress: (done, total) => emit({ t: "transcribe", track, done, total }),
          },
          log,
        ),
      );
      if (live) r.segments = [...live.segments, ...r.segments];
      ctx.results.push(r);
      // Only voices on a shared mic are still read from it (stages/text.ts).
      if (track === "me" && !(ctx.echo === "removed" && input.sharedMic)) ctx.mic = null;
    }
  } finally {
    await engine.stop();
    log(`asr engine stopped (${info.cloud ? `${info.name}: cloud, nothing to unload` : `${info.name} unloaded`})`);
  }
  ctx.segments = ctx.results.flatMap((r) => r.segments).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  ctx.dataset?.write(
    "dropped.json",
    ctx.results.flatMap((r) => r.dropped.map(({ words: _, ...s }) => s)),
  );
}
