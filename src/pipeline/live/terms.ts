/**
 * The meeting's terms for the live worker (tầng 1 prompt + tầng 3 lexicon), kept in step with what
 * the user edits while recording: the app writes the meeting's terms and context sentence (`about`) to
 * session.json (RecordingSession).
 * `refresh()` re-reads them (and the lexicon / prompt template files), at most every `everyMs`, and
 * rebuilds when they changed. Speech already transcribed keeps the old prompt; the pipeline after the
 * meeting runs tầng 3/4 and the summary with the terms as they are then.
 */
import fs from "node:fs";

import type { Config } from "../../core/config.js";
import { meetingTerms } from "../../domain/lang/glossary.js";
import { GlossaryRepo, LexiconRepo } from "../../adapters/storage/glossary.js";
import { Lexicon } from "../../domain/lang/lexicon.js";
import { sessionPrompt } from "../stages/prompt.js";
import { readSession } from "../../adapters/storage/sessions.js";

type Read = { terms: string[]; about: string; heard: string[] };

export class LiveTerms {
  prompt = "";
  sessionTerms: string[] = [];
  lexicon: Lexicon | null = null;
  /** Prompt terms of the current build (for the log). */
  used: string[] = [];
  private key = "";
  private checkedAt = 0;

  constructor(
    private readonly cfg: Config,
    private readonly dir: string,
    private readonly log: (m: string) => void = () => {},
    private readonly everyMs = 2000,
  ) {
    const t = this.read();
    this.build(t, this.stamp(t));
  }

  /** Re-read the meeting's terms; true when they were rebuilt. Never throws (keeps the old terms). */
  refresh(now = Date.now()): boolean {
    if (now - this.checkedAt < this.everyMs) return false;
    this.checkedAt = now;
    try {
      const t = this.read();
      const key = this.stamp(t);
      if (key === this.key) return false;
      this.build(t, key);
      this.log(`live: ${this.sessionTerms.length} term(s), ${this.used.length} in the prompt`);
      return true;
    } catch (e) {
      this.log(`live: terms not reloaded: ${(e as Error).message}`);
      return false;
    }
  }

  /** The meeting's terms, its context sentence (`about`, typed or guessed while recording) and the terms heard. */
  private read(): Read {
    const meta = readSession(this.dir);
    const terms = Array.isArray(meta.terms) ? meta.terms : meetingTerms(meta, new GlossaryRepo(this.cfg.paths.glossaryFiles).load());
    return { terms, about: meta.about ?? "", heard: meta.heardTerms ?? [] };
  }

  private stamp({ terms, about, heard }: Read): string {
    // Glossary files: the prompt template (and the "core" terms of a meeting without its own).
    const files = [...this.cfg.paths.glossaryFiles, ...this.cfg.paths.lexiconFiles].map((f) => {
      try {
        return fs.statSync(f).mtimeMs;
      } catch {
        return 0;
      }
    });
    return `${JSON.stringify([terms, about.trim(), heard])}|${files.join(",")}`;
  }

  private build({ terms, about, heard }: Read, key: string): void {
    const { prompt, sessionTerms, used } = sessionPrompt(this.cfg, terms, about, heard);
    this.prompt = prompt;
    this.sessionTerms = sessionTerms;
    this.used = used;
    // Deterministic and ~0 ms, so the live view gets the same term fixes as the final note.
    this.lexicon = this.cfg.layers.lexicon ? new Lexicon(new LexiconRepo(this.cfg.paths.lexiconFiles).load(), sessionTerms) : null;
    this.key = key;
  }
}
