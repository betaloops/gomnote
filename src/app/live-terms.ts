/**
 * Term suggestions of the meeting being recorded (logic in
 * domain/lang/live-terms.ts). Fed with the live transcript (LiveWorker segments, near-live or Soniox real-time)
 * and re-reads the user's notes; the suggestions go to AppState.recording.termHints.
 *
 * Library terms heard for sure are added without asking (chips, "×" takes one out). The unsure ones ask "Đúng / Không":
 * "Đúng" on a known or similar one adds the term to the meeting only (RecordingSession.setTerms → session.json → the worker's LiveTerms
 * picks it up within 2 s, so the next chunk has it in the prompt); on a new term it only queues it for review (lab #2,
 * #3: in the prompt new terms make whisper repeat its own mistakes). The library gets nothing during the meeting:
 * at stop, new terms the user used and suggestions left unanswered go to the review queue (session.json
 * `termHints` with `live`), "Có phải …?" ones under the word heard, so the queue asks again. "Không" lasts
 * for this meeting only (a hurried click must not fill the ignore list for good).
 *
 * Plain Node (no Electron): unit-tested.
 */
import { asrEngineDef } from "../adapters/asr/engine.js";
import type { Config } from "../core/config.js";
import type { LexiconEntry, TermHint } from "../core/data.js";
import type { Segment } from "../core/types.js";
import { GlossaryRepo, LexiconRepo } from "../adapters/storage/glossary.js";
import { readSession, readUserNotes, updateSession } from "../adapters/storage/sessions.js";
import { orderTerms } from "../domain/lang/glossary.js";
import { type LiveTermHint, liveTermHints, usable } from "../domain/lang/live-terms.js";
import { mergeTermHints, termKey } from "../domain/lang/term-hints.js";
import { plainMarks } from "../domain/output/marks.js";
import { sessionPrompt } from "../pipeline/stages/prompt.js";
import type { LiveTermView } from "../electron/ipc/views.js";
import { SIMILAR_MIN } from "../domain/lang/meeting-context.js";
import type { Store } from "./store.js";

/**
 * The sentence the live worker sends to whisper for these terms and context (shown under the context choice), or undefined
 * when it sends none: no live transcript, tầng 1 off, or an engine that takes no prompt (Soniox).
 */
export function livePrompt(cfg: Config, terms: string[], about: string, heard: string[] = []): string | undefined {
  if (!livePromptSent(cfg)) return undefined;
  return sessionPrompt(cfg, terms, about, heard).prompt || undefined;
}

/** Does the live worker send a whisper prompt at all (near-live on, tầng 1 on, an engine that takes one)? */
export function livePromptSent(cfg: Config): boolean {
  return cfg.live.enabled && cfg.asr.usePrompt && asrEngineDef(cfg).promptUse(cfg).sent;
}

/** What the class needs of the recording (RecordingController.session). */
export interface RecordingTerms {
  readonly id: string;
  readonly dir: string;
  readonly terms: string[];
  readonly about: string;
  readonly aboutAuto: boolean;
  readonly aboutOptions: { about: string; score: number }[];
  readonly heardTerms: string[];
  setTerms(terms: string[]): void;
  setHeardTerms(terms: string[]): void;
}

export interface LiveTermsDeps {
  store: Store;
  session: () => RecordingTerms | null;
  glossaryFiles: () => string[];
  lexiconFiles: () => string[];
  enabled: () => boolean;
  /** The whisper prompt these terms and context would make (undefined = none is sent): shown while recording. */
  prompt?: (terms: string[], about: string, heard: string[]) => string | undefined;
  log?: (m: string) => void;
  /** Recompute at most this often on transcript updates (ms). */
  everyMs?: number;
}

export type Outcome = { ok: true } | { ok: false; error: string };

/**
 * Heard for sure: a library term said ≥ 2 times (or typed in the notes), a word close to one heard ≥ SIMILAR_MIN times.
 * New terms never (lab #2, #3).
 */
const certain = (h: LiveTermHint) => h.kind === "known" || (h.kind === "similar" && h.count >= SIMILAR_MIN);

export class LiveTermSuggester {
  private segs: Segment[] = [];
  private dismissed = new Set<string>();
  /** Hints the user used this meeting, kept to queue the new ones at stop. */
  private used: LiveTermHint[] = [];
  private shown: LiveTermHint[] = [];
  /** Added without asking (heard for sure): shown with "Không phải" to take them out again. */
  private added: LiveTermHint[] = [];
  /** New terms the user said "Đúng" to: queued at stop. */
  private deferred: LiveTermHint[] = [];
  private at = 0;
  private lexicon: LexiconEntry[] | null = null;

  constructor(private readonly d: LiveTermsDeps) {}

  /** A new recording (or part): start empty. */
  reset(): void {
    this.segs = [];
    this.dismissed.clear();
    this.used = [];
    this.deferred = [];
    this.shown = [];
    this.added = [];
    this.at = 0;
    this.lexicon = null;
  }

  /** Keys (and terms) the user said no to in this meeting. */
  dismissedKeys(): Iterable<string> {
    return this.dismissed;
  }

  /** New live segments. */
  push(segments: Segment[]): void {
    this.segs.push(...segments);
    if (Date.now() - this.at >= (this.d.everyMs ?? 0)) this.update();
  }

  /** Recompute (also after the notes or the meeting's terms changed). Never throws. */
  update(): void {
    const rec = this.d.session();
    const r = this.d.store.state.recording;
    if (!rec || !r) return;
    if (this.d.enabled()) {
      this.at = Date.now();
      try {
        const repo = new GlossaryRepo(this.d.glossaryFiles());
        this.lexicon ??= new LexiconRepo(this.d.lexiconFiles()).load();
        const hints = () =>
          liveTermHints({
            segments: this.segs,
            notes: plainMarks(readUserNotes(rec.dir)),
            library: repo.terms(),
            lexicon: this.lexicon!,
            meetingTerms: rec.terms,
            ignore: repo.ignored(),
            dismissed: this.dismissed,
          });
        this.shown = hints();
        const sure = this.shown.filter(certain);
        if (sure.length) {
          this.add(rec, sure, repo);
          this.shown = hints();
        }
      } catch (e) {
        this.d.log?.(`live terms: ${(e as Error).message}`);
      }
    }
    this.publish(rec);
  }

  /** The recording's view: suggestions, terms added, the context and the prompt preview. One push when any changed. */
  private publish(rec: RecordingTerms): void {
    const r = this.d.store.state.recording;
    if (!r) return;
    const view = (h: LiveTermHint): LiveTermView => {
      const { key, kind, term, heard, count, quote, inNotes } = h;
      return { key, kind, term, heard, count, quote, inNotes };
    };
    const next = {
      termHints: this.shown.map(view),
      termsAdded: this.added.map(view),
      prompt: this.preview(rec),
      about: rec.about,
      aboutAuto: rec.aboutAuto,
      aboutOptions: rec.aboutOptions,
    };
    const prev = {
      termHints: r.termHints ?? [],
      termsAdded: r.termsAdded ?? [],
      prompt: r.prompt,
      about: r.about ?? "",
      aboutAuto: !!r.aboutAuto,
      aboutOptions: r.aboutOptions ?? [],
    };
    if (JSON.stringify(next) === JSON.stringify(prev)) return;
    Object.assign(r, next);
    this.d.store.changed();
  }

  /**
   * Terms heard for sure go into the meeting without a click (the user should not have to do
   * anything); "Không phải" takes one out. After the context guess (heardTerms set), they also join the heard terms.
   */
  private add(rec: RecordingTerms, hints: LiveTermHint[], repo: GlossaryRepo): void {
    const have = new Set(rec.terms.map(termKey));
    const fresh = hints.filter((h) => !have.has(termKey(h.term)));
    if (fresh.length) rec.setTerms(orderTerms([...rec.terms, ...fresh.map((h) => h.term)], repo.load()));
    if (rec.heardTerms.length) {
      const heard = new Set(rec.heardTerms.map(termKey));
      const more = hints.map((h) => h.term).filter((t) => !heard.has(termKey(t)));
      if (more.length) rec.setHeardTerms([...rec.heardTerms, ...more]);
    }
    for (const h of hints) {
      this.used.push(h);
      this.added.push(h);
      this.d.log?.(`live terms: ${h.term} (${h.kind}, ${h.count}×) → meeting, without asking`);
    }
  }

  /** "Không phải" on a term added without asking: out of the meeting (and the heard terms), not again this meeting. */
  reject(key: string): Outcome {
    const rec = this.d.session();
    const h = this.added.find((x) => x.key === key);
    if (!rec || !h) return { ok: false, error: "gone" };
    const k = termKey(h.term);
    rec.setTerms(rec.terms.filter((t) => termKey(t) !== k));
    if (rec.heardTerms.some((t) => termKey(t) === k)) rec.setHeardTerms(rec.heardTerms.filter((t) => termKey(t) !== k));
    this.added = this.added.filter((x) => x !== h);
    this.used = this.used.filter((x) => x !== h);
    this.dismissed.add(h.key);
    this.dismissed.add(k);
    this.d.log?.(`live terms: ${h.term} rejected by the user`);
    this.update();
    return { ok: true };
  }

  private preview(rec: RecordingTerms): string | undefined {
    try {
      return this.d.prompt?.(rec.terms, rec.about, rec.heardTerms) || undefined;
    } catch (e) {
      this.d.log?.(`live prompt: ${(e as Error).message}`);
      return undefined;
    }
  }

  /** "Đúng" on a library or similar term: into this meeting's terms (the next chunk's prompt). */
  use(key: string): Outcome {
    const rec = this.d.session();
    const h = this.shown.find((x) => x.key === key);
    if (!rec || !h) return { ok: false, error: "gone" };
    if (!usable(h.kind)) return { ok: false, error: "new" }; // new terms: review queue only (lab #2, #3)
    if (!rec.terms.some((t) => termKey(t) === termKey(h.term))) {
      rec.setTerms(orderTerms([...rec.terms, h.term], new GlossaryRepo(this.d.glossaryFiles()).load()));
    }
    this.used.push(h);
    this.d.log?.(`live terms: ${h.term} (${h.kind}) → meeting`);
    this.update();
    return { ok: true };
  }

  /** "Đúng" on a new term: off the screen for this meeting, into the review queue at stop. */
  later(key: string): Outcome {
    const h = this.shown.find((x) => x.key === key);
    if (!h) return { ok: false, error: "gone" };
    this.deferred.push(h);
    this.dismissed.add(key);
    this.update();
    return { ok: true };
  }

  /** "Bỏ qua": not again in this meeting. */
  dismiss(key: string): Outcome {
    this.dismissed.add(key);
    this.update();
    return { ok: true };
  }

  /**
   * After the recording stopped (session.json is free): new terms used and suggestions still on screen go to the
   * review queue. Known library terms need no review. Never throws.
   */
  finish(dir: string): void {
    const queued = [...this.used, ...this.deferred, ...this.shown.filter((h) => !this.used.includes(h))]
      .filter((h) => h.kind !== "known")
      .map((h): TermHint => ({ term: h.heard ?? h.term, at: h.at, quote: h.quote, count: h.count, live: true }));
    this.reset();
    if (!queued.length) return;
    try {
      const meta = readSession(dir);
      updateSession(dir, { termHints: mergeTermHints(meta.termHints, queued) });
    } catch (e) {
      this.d.log?.(`live terms: not queued: ${(e as Error).message}`);
    }
  }
}
