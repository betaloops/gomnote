/**
 * The meeting's context, guessed while recording (the user should
 * not have to type anything). Logic in domain/lang/meeting-context.ts; measured in gomnote-lab #7 (a guess at minute 4
 * + the meeting's terms: −9 to −10 WER points against the plain term list).
 *
 * At each of GUESS_AT_SEC one LLM call reads the whole transcript so far and the user's notes, until the user picks. The
 * model answers in structured JSON (meeting-context.ts ContextOutput): up to 3 topics and the heard terms, each with a
 * score. The best topic goes into the prompt at once (RecordingSession.setAbout(…, auto, options)), the heard terms
 * first in it, and the user may pick another topic or none (`choose`; there is no field to type in): no guess after that.
 *
 * Every prompt change moves ~3% of the words (lab #2, #3): a later guess sees the earlier options and repeats one that is
 * still right word for word; the prompt then stays as it is. An unsure later answer keeps the earlier options.
 *
 * During a meeting only an API model may run (RAM rule: whisper is loaded); with a local LLM there is no guess. The
 * transcript so far and the notes go to that API, like the summary does after the meeting.
 */
import type { Config } from "../core/config.js";
import type { LLMProvider } from "../core/llm.js";
import { createProvider, resolveLlm } from "../adapters/llm/index.js";
import { isApiProvider } from "../adapters/llm/apis.js";
import type { Segment } from "../core/types.js";
import type { SessionMeta } from "../core/data.js";
import type { TemplateChoice } from "../domain/prompts/meeting.js";
import type { LiveContextState } from "../electron/ipc/views.js";
import { GlossaryRepo, LexiconRepo } from "../adapters/storage/glossary.js";
import { guessContext, saidTerms } from "../domain/lang/meeting-context.js";
import type { Store } from "./store.js";

/**
 * Meeting seconds of transcript at which to guess, while the user has not picked. First at 4 minutes (lab #7: unsure at 2
 * and 3, right at 4); last at 15, as chunks made with an older sentence are redone after the meeting only up to there
 * (live/store.ts STALE_REDO_MAX_SEC). Each entry is one call, failed ones included: at most 5 a recording.
 */
export const GUESS_AT_SEC = [240, 360, 540, 720, 900];
/** At least this much new transcript between two guesses (the live transcript can lag, then jump past several entries). */
export const GUESS_GAP_SEC = 120;

/** What the class needs of the recording (RecordingSession). */
export interface RecordingContext {
  readonly id: string;
  /** 0 = the first part; more = resumed. */
  readonly part: number;
  readonly terms: string[];
  readonly about: string;
  readonly aboutAuto: boolean;
  readonly aboutOptions: { about: string; score: number }[];
  readonly heardTerms: string[];
  setAbout(about: string | undefined, auto?: boolean, options?: { about: string; score: number }[]): void;
  setHeardTerms(terms: string[]): void;
  /** Summary template chosen / suggested (SessionMeta.template, templateSuggest). */
  readonly template?: string;
  readonly templateSuggest?: SessionMeta["templateSuggest"];
  setTemplateSuggest?(s: SessionMeta["templateSuggest"]): void;
}

export interface LiveContextDeps {
  store: Store;
  session: () => RecordingContext | null;
  glossaryFiles: () => string[];
  lexiconFiles: () => string[];
  /** Off: live.autoContext false, or no whisper prompt is sent (Soniox, tầng 1 off, no near-live). */
  enabled: () => "on" | "disabled" | "no-prompt";
  /** An API model (null: none, or the LLM is local). Made per call: the user may add a key mid-meeting. */
  llm: () => LLMProvider | null;
  /** The meeting's folder name (a hint for the model) and the user's own words about their work. */
  folder: () => string;
  profile: () => string;
  /** The user's notes of this meeting so far ("Ghi chú của tôi"); "" = none. */
  notes: () => string;
  /** Keys of terms the user said no to in this meeting (LiveTermSuggester.dismissedKeys). */
  dismissed?: () => Iterable<string>;
  /** The guess was written or the user picked: refresh the recording's view (LiveTermSuggester.update). */
  applied: () => void;
  /**
   * Summary templates the same call may pick from (docs/design/summary-templates.md "Template suggestion"); asked only while the
   * meeting has neither a template nor a suggestion. `suggested`: one was written (the meeting view shows it).
   */
  templates?: () => readonly TemplateChoice[];
  suggested?: () => void;
  log?: (m: string) => void;
}

/**
 * The API model a guess may use during a meeting: the chosen LLM when it is an API, else the first API with a key
 * (Anthropic → OpenAI), even when notes are summarized locally. Null: no key. A local model never: whisper is loaded (RAM rule).
 */
export function liveLlm(cfg: Config, env: NodeJS.ProcessEnv): LLMProvider | null {
  const pick = (c: Config) => {
    try {
      return resolveLlm(c, env);
    } catch {
      return null; // "local" without its model: not usable here anyway
    }
  };
  let choice = pick(cfg);
  if (!choice || !isApiProvider(choice.kind)) choice = pick({ ...cfg, llm: { ...cfg.llm, provider: "auto" } });
  if (!choice || !isApiProvider(choice.kind)) return null;
  return createProvider(cfg, choice, env);
}

export class LiveContextGuesser {
  private segs: Segment[] = [];
  /** Guesses made, and the transcript second of the last one. */
  private tries = 0;
  private triedAt = 0;
  private busy = false;
  private running: Promise<void> | null = null;
  private done = false;
  /** Recording id the current state belongs to: a reply that comes after a stop (or a new recording) is dropped. */
  private id = "";

  constructor(private readonly d: LiveContextDeps) {}

  /** A new recording (or part): a context already there (guessed or picked in an earlier part) is kept. */
  reset(): void {
    const rec = this.d.session();
    this.segs = [];
    this.tries = 0;
    this.triedAt = 0;
    this.busy = false;
    this.id = rec?.id ?? "";
    this.done = !!rec?.about || !!rec?.aboutOptions.length;
    this.set(this.done ? { state: "done" } : this.initial());
  }

  /** New live segments: guess when there is enough. Never throws (the guess runs in the background). */
  push(segments: Segment[]): void {
    this.segs.push(...segments);
    void this.tryGuess();
  }

  /**
   * The user picked guess `index` of the offered ones, or none (-1): that one goes into the prompt from the next chunk
   * (none: the terms only). The chunks made with the other one are redone after the meeting (live/store.ts beforeContext).
   */
  choose(index: number): { ok: true } | { ok: false; error: string } {
    const rec = this.d.session();
    if (!rec) return { ok: false, error: "not recording" };
    const opts = rec.aboutOptions;
    if (index >= opts.length || (index < 0 && index !== -1)) return { ok: false, error: "gone" };
    const about = index < 0 ? undefined : opts[index]!.about;
    rec.setAbout(about);
    this.done = true;
    this.set({ state: "done" });
    this.d.log?.(`live context: the user picked ${about ? JSON.stringify(about) : "none"}`);
    this.d.applied();
    return { ok: true };
  }

  private initial(): LiveContextState {
    const on = this.d.enabled();
    if (on !== "on") return { state: "off", reason: on };
    return { state: "waiting" };
  }

  /** Guess if it is time; while a call is out, the same promise (tests await it). Never rejects. */
  tryGuess(): Promise<void> {
    if (this.running) return this.running;
    const p = this.attempt().finally(() => {
      if (this.running === p) this.running = null;
    });
    this.running = p;
    return p;
  }

  /** Transcript seconds this part has: a resumed part starts late in the meeting, with nothing of the earlier ones. */
  private heardSec(rec: RecordingContext): number {
    const end = this.segs.reduce((m, s) => Math.max(m, s.end), 0);
    return rec.part > 0 && this.segs.length ? end - Math.min(...this.segs.map((s) => s.start)) : end;
  }

  /** After a guess: wait for the next one, or stop after the last (with options: the best stays in use). */
  private settle(rec: RecordingContext): void {
    this.done = this.tries >= GUESS_AT_SEC.length;
    if (!this.done) this.set({ state: "waiting", tries: this.tries });
    else this.set(rec.aboutOptions.length ? { state: "done" } : { state: "off", reason: "gave-up" });
  }

  private async attempt(): Promise<void> {
    if (this.done || this.busy) return;
    const rec = this.d.session();
    if (!rec || rec.id !== this.id) return;
    if (this.d.enabled() !== "on") return;
    const t = this.heardSec(rec);
    const next = GUESS_AT_SEC[this.tries];
    if (next === undefined || t < next || (this.tries && t - this.triedAt < GUESS_GAP_SEC)) return;
    const llm = this.d.llm();
    if (!llm) {
      this.done = true;
      this.set({ state: "off", reason: "no-api" });
      return;
    }
    this.busy = true;
    this.tries++;
    this.triedAt = t;
    this.set({ state: "guessing" });
    const id = rec.id;
    try {
      const repo = new GlossaryRepo(this.d.glossaryFiles());
      const segments = [...this.segs];
      const said = saidTerms({
        segments,
        library: repo.terms(),
        lexicon: new LexiconRepo(this.d.lexiconFiles()).load(),
        meetingTerms: rec.terms,
        ignore: repo.ignored(),
        dismissed: this.d.dismissed?.(),
      });
      const t0 = Date.now();
      const askTemplate = !rec.template && !rec.templateSuggest && !!rec.setTemplateSuggest;
      const templates = askTemplate ? (this.d.templates?.() ?? []) : [];
      const { guess, checked, template } = await guessContext(llm, {
        segments,
        said,
        folder: this.d.folder(),
        profile: this.d.profile(),
        templates,
        notes: this.d.notes(),
        previous: rec.aboutOptions,
      });
      this.d.log?.(
        `live context ${this.tries}/${GUESS_AT_SEC.length} @${Math.round(t)}s (${Date.now() - t0} ms, ${llm.label}): ${JSON.stringify(guess)} → ${
          checked.options.length ? checked.options.map((o) => `${o.about} (${o.score})`).join(" | ") : "none"
        }${checked.rejected.length ? `; not used: ${checked.rejected.join("; ")}` : ""}`,
      );
      const now = this.d.session();
      // Stopped, another recording, or already settled meanwhile.
      if (!now || now.id !== id || this.id !== id || this.done) return;
      if (template && !now.template && !now.templateSuggest && now.setTemplateSuggest) {
        now.setTemplateSuggest({ id: template, from: "context" });
        this.d.log?.(`template suggested: ${template} (context)`);
        this.d.suggested?.();
      }
      const best = checked.options[0]?.about;
      if (best) {
        // Same context as before: the heard terms keep their order too, so the prompt does not move.
        if (best !== now.about) {
          // The heard terms the model picked first, then the others heard (most first): they open "Bàn về …".
          const pick = new Set(checked.terms);
          now.setHeardTerms([...checked.terms, ...said.map((s) => s.term).filter((x) => !pick.has(x))]);
        }
        now.setAbout(best, true, checked.options);
      }
      this.settle(now);
      if (best) this.d.applied();
    } catch (e) {
      this.d.log?.(`live context: ${(e as Error).message}`);
      const now = this.d.session();
      if (now?.id === id && this.id === id && !this.done) this.settle(now);
    } finally {
      this.busy = false;
      await llm.stop?.();
    }
  }

  private set(c: LiveContextState): void {
    const r = this.d.store.state.recording;
    if (!r || JSON.stringify(r.context) === JSON.stringify(c)) return;
    r.context = c;
    this.d.store.changed();
  }
}
