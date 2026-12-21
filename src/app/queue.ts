/**
 * Processing queue: meetings waiting for their notes, run one at a time (whisper and the LLM never share
 * RAM, ADR 0006, docs/decisions/0006-ram-sequential.md). While a recording with near-live runs, whisper belongs to its worker
 * (one model at a time, additional architecture decision #6): the queue waits.
 * It also waits for a model the note needs that is still downloading (app/models.ts): the run would fail.
 * Its state is the window's (`queue`, `processing`, `queueWait` in AppState).
 */
import type { ProcessingRun } from "../core/data.js";
import { t } from "../core/i18n/index.js";
import type { PipelineEvent } from "../core/pipeline-events.js";
import { applyStep, finishSteps, stageLabel, stagePhase } from "./stage.js";
import type { Store } from "./store.js";

export interface QueueDeps {
  store: Store;
  /** Run step 1 for one meeting; resolves with the CLI exit code. `event`: its progress (pipeline-events.ts). */
  run: (id: string, o: { mode: RunMode; event: (e: PipelineEvent) => void }) => Promise<number>;
  /** Keep the steps of a finished run with the meeting (session.json `run`), before `done`. Errors are dropped. */
  saveRun?: (id: string, run: ProcessingRun) => void;
  now?: () => number;
  /** false while whisper belongs to someone else (a recording with near-live). */
  mayRun: () => boolean;
  /** Why to hold the line now (a model the note needs is still downloading); shown as AppState.queueWait. null = go. */
  waitFor?: () => string | null;
  /** One meeting finished (ok = notes written). */
  done: (id: string, ok: boolean) => void;
  meetingsChanged: () => void;
  stopping: () => boolean;
  /** How long to wait before asking `mayRun` again. */
  waitMs?: number;
}

/**
 * How a meeting is processed: `normal` = first notes (the near-live transcript reused); `fresh` = "Tạo lại ghi chú",
 * transcribe everything again; `summary` = "Tóm tắt lại", only the summary from the transcript the note has.
 */
export type RunMode = "normal" | "fresh" | "summary";

export class ProcessingQueue {
  /** Meetings queued for something else than their first notes. */
  private readonly modes = new Map<string, RunMode>();
  private draining = false;
  private idle: Promise<void> = Promise.resolve();

  constructor(private readonly d: QueueDeps) {}

  private get state() {
    return this.d.store.state;
  }

  enqueue(id: string, o: { mode?: RunMode } = {}): void {
    if (o.mode && o.mode !== "normal") this.modes.set(id, o.mode);
    else if (!this.state.queue.includes(id)) this.modes.delete(id);
    if (!this.state.queue.includes(id) && this.state.processing?.id !== id) this.state.queue.push(id);
    this.d.store.changed();
    void this.drain();
  }

  /** Drop a waiting meeting (moved to the Trash). */
  remove(id: string): void {
    this.state.queue = this.state.queue.filter((q) => q !== id);
    this.modes.delete(id);
  }

  /** Resolves when the queue is empty (or the app is stopping). Tests. */
  whenIdle(): Promise<void> {
    return this.idle;
  }

  private drain(): Promise<void> {
    if (this.draining) return this.idle;
    this.draining = true;
    this.idle = this.loop().finally(() => {
      this.draining = false;
    });
    return this.idle;
  }

  private async loop(): Promise<void> {
    while (this.state.queue.length && !this.d.stopping()) {
      const wait = this.d.waitFor?.() ?? null;
      if (wait !== this.state.queueWait) {
        this.state.queueWait = wait;
        this.d.store.changed();
      }
      if (wait || !this.d.mayRun()) {
        await new Promise((r) => setTimeout(r, this.d.waitMs ?? 2000));
        continue;
      }
      const id = this.state.queue.shift()!;
      const now = this.d.now ?? Date.now;
      const startedAt = now();
      const steps: ProcessingRun["steps"] = [];
      this.state.processing = { id, stage: t("Preparing…"), phase: null, steps };
      this.d.store.changed();
      this.d.meetingsChanged();
      const event = (e: PipelineEvent) => {
        const p = this.state.processing;
        if (p?.id !== id) return;
        const label = stageLabel(e);
        const phase = stagePhase(e);
        const stepped = applyStep(steps, e, now());
        if (label) p.stage = label;
        if (phase) p.phase = phase;
        if (label || phase || stepped) this.d.store.changed();
      };
      const mode = this.modes.get(id) ?? "normal";
      this.modes.delete(id);
      let code: number;
      try {
        code = await this.d.run(id, { mode, event });
      } catch {
        code = 1;
      }
      const ok = code === 0;
      finishSteps(steps, ok, now());
      this.state.processing = null;
      try {
        this.d.saveRun?.(id, { mode, startedAt, endedAt: now(), ok, steps });
      } catch {
        /* display only: the notes are there either way */
      }
      this.d.done(id, ok);
      this.d.store.changed();
      this.d.meetingsChanged();
    }
    if (this.state.queueWait) {
      this.state.queueWait = null;
      this.d.store.changed();
    }
  }
}
