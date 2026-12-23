/**
 * Mục "Thuật ngữ": the term library
 * (one list A→Z, no groups: adapters/storage/glossary.ts), the queue of suggested terms (term-queue.ts) and the ignore
 * list, as one view. Nothing enters the library without the user: suggestions wait in the queue.
 *
 * Every edit returns the new view; an edit that fails (empty name, unreadable file…) comes back as { ok: false }
 * with nothing written. `termsPending` in the app state (sidebar count) follows the queue.
 *
 * Plain Node (no Electron): unit-tested.
 */
import { GlossaryRepo } from "../adapters/storage/glossary.js";
import type { TermsView } from "../electron/ipc/views.js";
import { acceptTerm, confirmVariant, dismissTerm, termQueue } from "./term-queue.js";
import type { Store } from "./store.js";

/** Result of an edit. `terms` is missing only when the library cannot be read at all. */
export interface TermsResult {
  ok: boolean;
  error?: string;
  terms?: TermsView;
}

export interface TermServiceOptions {
  /** Recordings folder. */
  root: () => string;
  /** Glossary files (edits go to the last). */
  files: () => string[];
  /** Lexicon files (tầng 3; "Có phải …?" adds variants to the last). */
  lexiconFiles: () => string[];
  store: Store;
  /** Accepting a term adds it to the meetings that suggested it. */
  meetingsChanged: () => void;
  /** The user changed the library: sync sends it. */
  edited?: () => void;
  log?: (m: string) => void;
}

/** A→Z the way a Vietnamese reader sorts, case and accents aside ("ad set" next to "Ad"). */
const byName = (a: string, b: string) => a.localeCompare(b, "vi", { sensitivity: "base" });

export class TermService {
  constructor(private readonly o: TermServiceOptions) {}

  private get repo(): GlossaryRepo {
    return new GlossaryRepo(this.o.files());
  }

  /** The session being recorded: its session.json belongs to the recorder. */
  private skip(): string | undefined {
    return this.o.store.state.recording?.id;
  }

  /** The whole library, the queue and the ignore list. Throws when the glossary file cannot be read. */
  view(): TermsView {
    const repo = this.repo;
    const queue = termQueue(this.o.root(), this.o.files(), this.skip());
    this.setPending(queue.length);
    return {
      terms: [...new Set(repo.terms())].sort(byName),
      queue,
      ignored: repo.ignored(),
    };
  }

  /** Recount the queue (meetings changed: a run may have suggested terms). Never throws. */
  refresh(): void {
    try {
      this.setPending(termQueue(this.o.root(), this.o.files(), this.skip()).length);
    } catch (e) {
      this.o.log?.(`terms: queue not counted: ${(e as Error).message}`);
    }
  }

  private setPending(n: number): void {
    const s = this.o.store.state;
    if (s.termsPending === n) return;
    s.termsPending = n;
    this.o.store.changed();
  }

  private run(edit: () => void, meetings = false): TermsResult {
    try {
      edit();
    } catch (e) {
      return { ok: false, error: (e as Error).message, ...this.safeView() };
    }
    this.o.edited?.();
    if (meetings) this.o.meetingsChanged();
    return { ok: true, ...this.safeView() };
  }

  private safeView(): { terms?: TermsView } {
    try {
      return { terms: this.view() };
    } catch {
      return {};
    }
  }

  addTerm(term: string): TermsResult {
    return this.run(() => {
      this.repo.addTerm(term);
    });
  }

  removeTerm(term: string): TermsResult {
    return this.run(() => this.repo.deleteTerm(term));
  }

  /** A queued term into the library, spelled as the user wrote it, and into the meetings that suggested it. */
  accept(key: string, term: string): TermsResult {
    return this.run(() => {
      acceptTerm(this.o.root(), this.o.files(), key, term, this.skip());
    }, true);
  }

  /** "Có phải SkyTalk?" → yes: `term` becomes a tầng 3 variant of library term `like`, and leaves the queue. */
  confirmVariant(key: string, term: string, like: string): TermsResult {
    return this.run(() => confirmVariant(this.o.root(), this.o.files(), this.o.lexiconFiles(), key, term, like, this.skip()), true);
  }

  /** "Không gợi ý nữa": off the queue, onto the ignore list. */
  dismiss(key: string, term: string): TermsResult {
    return this.run(() => dismissTerm(this.o.root(), this.o.files(), key, term, this.skip()));
  }

  /** Off the ignore list: later meetings may suggest it again. */
  unignore(term: string): TermsResult {
    return this.run(() => this.repo.unignore(term));
  }
}
