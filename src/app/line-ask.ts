/**
 * "Check against the transcript" / "Make it shorter" on one line of the summary (docs/design/notes.md "AI on one line").
 * One question at a time, with the LLM chosen in Settings; it changes nothing, the window sends an edit when the user
 * takes the answer.
 *
 * A local model runs under the app itself, loaded for the question and unloaded after it. It shares RAM with whisper like
 * everywhere (ADR 0006): not while notes are being made or whisper transcribes a recording, and a recording that starts
 * takes the RAM back (`release`).
 */
import type { Config } from "../core/config.js";
import { lang, t } from "../core/i18n/index.js";
import type { LLMProvider } from "../core/llm.js";
import { createProvider, isRemoteLlm, resolveLlm } from "../adapters/llm/index.js";
import { checkLine, shortenLine, type LineAsk, type LineProposal } from "../domain/summarize/line.js";
import { lineToAsk } from "./meetings.js";
import type { Store } from "./store.js";

export type LineAnswer = { ok: true; proposal: LineProposal } | { ok: false; error: string; canceled?: boolean };

export interface LineAskDeps {
  root: () => string;
  store: Store;
  config: () => Config;
  /** Environment with the API keys (AiSettingsService.childEnv). */
  env: () => NodeJS.ProcessEnv;
  /** The LLM in use, or why there is none. Tests pass a fake. */
  llm?: () => { llm: LLMProvider; remote: boolean } | { error: string };
  log?: (m: string) => void;
}

interface Run {
  llm: LLMProvider;
  remote: boolean;
  /** Set when stopped: what to say instead of the error the stop causes. */
  stopped: string | null;
  done: Promise<unknown>;
}

export class LineAssistant {
  private run: Run | null = null;
  /** Goes up with every question and every cancel: only the newest one runs. */
  private n = 0;

  constructor(private readonly d: LineAskDeps) {}

  /** A local model is in RAM for a question: the processing queue waits. */
  get holdsModel(): boolean {
    return !!this.run && !this.run.remote;
  }

  async ask(id: string, at: { line: number; was: string }, ask: LineAsk): Promise<LineAnswer> {
    const mine = ++this.n;
    await this.stop("");
    if (mine !== this.n) return { ok: false, error: "", canceled: true };
    try {
      const x = lineToAsk(this.d.root(), id, at);
      if (ask === "check" && !x.segments.length) return { ok: false, error: t("This meeting has no transcript to check against.") };
      const pick = this.pick();
      if ("error" in pick) return { ok: false, error: pick.error };
      const busy = pick.remote ? null : this.busy();
      if (busy) return { ok: false, error: busy };
      const { llm, remote } = pick;
      const run: Run = { llm, remote, stopped: null, done: Promise.resolve() };
      const context = { about: this.d.config().profile.about, language: x.language };
      const t0 = Date.now();
      const work = (async () => {
        try {
          await llm.start?.();
          if (run.stopped !== null) throw new Error("stopped");
          return ask === "check"
            ? await checkLine(llm, x.raw, { ...x, context, english: lang() === "en" })
            : await shortenLine(llm, x.raw, context, x.written);
        } finally {
          await llm.stop?.();
          if (this.run === run) this.run = null;
        }
      })();
      run.done = work.catch(() => {});
      this.run = run;
      try {
        const proposal = await work;
        if (run.stopped !== null) return { ok: false, error: run.stopped, canceled: !run.stopped };
        this.d.log?.(
          `line ${ask}: ${proposal.verdict} (${Date.now() - t0} ms, ${llm.label}${proposal.partial ? ", part of the transcript" : ""})`,
        );
        return { ok: true, proposal: this.named(proposal) };
      } catch (e) {
        if (run.stopped !== null) return { ok: false, error: run.stopped, canceled: !run.stopped };
        this.d.log?.(`line ${ask} failed (${llm.label}): ${(e as Error).message}`);
        return { ok: false, error: (e as Error).message.split("\n")[0]! };
      }
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** The user does not want the answer any more, or the app quits. */
  cancel(): Promise<void> {
    this.n++;
    return this.stop("");
  }

  /** Whisper needs the RAM (a recording starts): a local model goes. One that runs elsewhere may go on. */
  release(): Promise<void> {
    return this.holdsModel ? this.stop(t("Stopped: the recording needs the memory. Try again after the meeting.")) : Promise.resolve();
  }

  private async stop(why: string): Promise<void> {
    const run = this.run;
    if (!run) return;
    run.stopped ??= why;
    // A cloud answer still on its way is dropped when it comes; nobody waits for it.
    if (run.remote) {
      this.run = null;
      return;
    }
    await run.llm.stop?.();
    await run.done;
  }

  private busy(): string | null {
    const s = this.d.store.state;
    if (s.processing)
      return t("Notes are being made, and the model on this computer does one thing at a time. Try again when they are ready.");
    if (s.recording && this.d.config().live.enabled)
      return t("Not while recording: the memory is needed for the transcript. Try again after the meeting.");
    return null;
  }

  private pick(): { llm: LLMProvider; remote: boolean } | { error: string } {
    if (this.d.llm) return this.d.llm();
    const cfg = this.d.config();
    const env = this.d.env();
    const choice = resolveLlm(cfg, env); // throws: "local" without its model
    if (choice.kind === "none") return { error: t("No language model: {reason}.", { reason: choice.reason }) };
    const llm = createProvider(cfg, choice, env)!;
    return { llm, remote: isRemoteLlm(choice.kind) };
  }

  /** "Tôi" / "Họ" of the transcript as the window calls them. */
  private named(p: LineProposal): LineProposal {
    const me = this.d.store.state.profileName.trim() || t("Me");
    const who = (w: string) => (w === "Tôi" ? me : w === "Họ" ? t("Them") : w);
    return { ...p, evidence: p.evidence.map((e) => ({ ...e, who: who(e.who) })) };
  }
}
