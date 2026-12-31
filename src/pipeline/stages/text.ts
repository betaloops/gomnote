/** Stages on the transcript between ASR and the LLM, and after it: no model of their own except CAM++ (speakers). */
import path from "node:path";
import { Lexicon } from "../../domain/lang/lexicon.js";
import { GlossaryRepo, LexiconRepo } from "../../adapters/storage/glossary.js";
import { notesLanguage } from "../../domain/lang/meeting-language.js";
import { libraryTermsSaid } from "../../domain/lang/meeting-context.js";
import { termKey } from "../../domain/lang/term-hints.js";
import { NoteRepo } from "../../adapters/storage/notes.js";
import { labelsIn } from "../../domain/prompts/language.js";
import { wordTimes } from "../../domain/output/word-times.js";
import { timedWords } from "../../adapters/speaker/diarize.js";
import { t as tr } from "../../core/i18n/index.js";
import { timed, type RunContext, type RunInput } from "../stage.js";
import type { TrackResult } from "../transcribe.js";

/** Less speech than this on the computer's side (s): nobody was on a call. A chime or two may still sound like speech. */
const NO_CALL_SEC = 10;

/**
 * Do several people talk into this mic? What the user said (session.json `sharedMic`), else: a meeting in one room, i.e.
 * nobody spoke on the computer's side. In a call it is not guessed: without headphones the others are on the mic too.
 */
export function sharedMic(input: RunInput, results: TrackResult[]): boolean {
  if (input.sharedMic !== undefined) return input.sharedMic;
  return !results.some((r) => r.track !== "me" && r.stats.speechSec >= NO_CALL_SEC);
}

/** Who is speaking on the multi-speaker tracks. Never fatal: without it the note says "Họ" (a shared mic: "Tôi"). */
export async function speakersStage(ctx: RunContext): Promise<void> {
  const mic = ctx.input.tracks.find((x) => x.track === "me");
  const shared = !!mic && ctx.cfg.speakers.enabled && sharedMic(ctx.input, ctx.results);
  if ((ctx.multi.length || shared) && ctx.segments.length) {
    try {
      ctx.emit({ t: "speakers" });
      // Decoded again only now that whisper is gone: an hour of audio is 230 MB.
      if (shared)
        ctx.multi.unshift({ track: "me", pcm: ctx.mic ?? (await timed(ctx, "decode_shared_mic", () => ctx.deps.loadAudio(mic.file))) });
      const r = await timed(ctx, "speakers", () =>
        ctx.deps.identifySpeakers(ctx.cfg, ctx.multi, ctx.segments, path.join(new NoteRepo().clipDir(ctx.out), ctx.versionId), ctx.log),
      );
      ctx.speakers = r.speakers;
      ctx.segments = r.segments;
    } catch (e) {
      ctx.log(`speakers failed: ${(e as Error).message}`);
      ctx.warnings.push(tr("Could not tell the speakers apart: {error}", { error: (e as Error).message.split("\n")[0]! }));
    }
  }
  ctx.multi.length = 0; // release the PCM before the LLM loads
  ctx.mic = null;
}

/** Voices without a name are called in the language of the notes, also when an earlier run called them in the other one. */
export function speakerLabelsStage(ctx: RunContext): void {
  ctx.speakers = labelsIn(ctx.speakers, notesLanguage(ctx.cfg, ctx.segments));
}

/**
 * Later layers rewrite text, so raw word timing would go stale on the segments: kept aside (by id) and
 * aligned to the final text at the end (`wordTimesStage`), for the transcript player.
 */
export function setWordsAside(ctx: RunContext): void {
  for (const s of ctx.segments) {
    const w = timedWords(s);
    if (w) ctx.rawWords.set(s.id, w);
  }
  ctx.segments = ctx.segments.map(({ words: _, ...s }) => s);
  ctx.dataset?.stage("raw", ctx.segments); // after the speaker cut, so every later stage aligns by id
}

/**
 * Tầng 3: deterministic lexicon, only this session's terms: the meeting's own, plus the library terms said in it
 * (meeting-context.ts libraryTermsSaid; they also reach tầng 4 and the note's term list).
 */
export function lexiconStage(ctx: RunContext): void {
  if (ctx.cfg.layers.lexicon) {
    ctx.emit({ t: "lexicon" });
    const entries = new LexiconRepo(ctx.cfg.paths.lexiconFiles).load();
    const have = new Set(ctx.sessionTerms.map(termKey));
    const said = libraryTermsSaid(ctx.segments, new GlossaryRepo(ctx.cfg.paths.glossaryFiles).terms(), entries).filter(
      (t) => !have.has(termKey(t)),
    );
    if (said.length) {
      ctx.sessionTerms = [...ctx.sessionTerms, ...said];
      ctx.log(`tầng 3: + ${said.length} library terms said in the meeting: ${said.join(", ")}`);
    }
    const lex = new Lexicon(entries, ctx.sessionTerms);
    const r = lex.apply(ctx.segments);
    ctx.segments = r.segments;
    ctx.corrections.push(...r.corrections);
    ctx.log(`tầng 3: ${r.corrections.length} corrections (${lex.size} patterns)`);
  }
  ctx.dataset?.stage("lexicon", ctx.segments);
}

/** When each word of the final text is spoken (transcript player highlight). */
export function wordTimesStage(ctx: RunContext): void {
  let n = 0;
  ctx.segments = ctx.segments.map((s) => {
    const raw = ctx.rawWords.get(s.id);
    const wt = raw ? wordTimes(s.text, raw, s.start, s.end) : undefined;
    if (wt) n++;
    return wt ? { ...s, wt } : s;
  });
  ctx.rawWords.clear();
  ctx.log(`word times: ${n}/${ctx.segments.length} segments`);
}
