/**
 * Near-live worker of the recording (CLAUDE.md, additional architecture decision #3): a CLI child next to the recording.
 * Its whisper goes through the RAM gate; the queue does not start a pipeline while a recording runs, so the
 * two never compete. This class keeps what the window asks for when it (re)opens: the segments so far and
 * the tentative text (real-time only), and the worker's status in AppState.recording.live.
 */
import type { LiveEvent } from "../core/live.js";
import type { Segment } from "../core/types.js";
import type { Store } from "./store.js";

/** A running worker (cli-runner.ts `live`; tests pass a fake). */
export interface WorkerProcess {
  /** Resolves when it has ended. */
  readonly exited: Promise<void>;
  /** Asks it to unload whisper and end. */
  stop(): void;
  /** Ends it by force. */
  kill(): void;
}

export interface LiveDeps {
  store: Store;
  enabled: () => boolean;
  /** A model the worker needs is not on this computer yet (still downloading): no worker, the transcript comes after. */
  missingModels?: () => boolean;
  spawn: (dir: string, part: number, h: { onEvent: (e: LiveEvent) => void; onExit: (child: WorkerProcess) => void }) => WorkerProcess;
  /** Straight to the window (no state push). */
  sendSegments: (s: Segment[]) => void;
  /** The transcript so far of a meeting that is continued (app/live-transcript.ts). */
  earlier?: (dir: string) => Segment[];
  sendPartial: (p: { track: string; start: number; text: string }) => void;
  log: (m: string) => void;
  /** Asked to stop → ended by force after this long. */
  killAfterMs?: number;
}

export type Partials = Record<string, { start: number; text: string }>;

export class LiveWorker {
  private proc: WorkerProcess | null = null;
  private segs: Segment[] = [];
  /** Real-time (Soniox): tentative text per track, replaced on every update, never stored. */
  private parts: Partials = {};

  constructor(private readonly d: LiveDeps) {}

  get segments(): Segment[] {
    return this.segs;
  }

  get partials(): Partials {
    return this.parts;
  }

  /** A meeting is about to be continued: the window gets its transcript so far, then what is said from here on. */
  load(dir: string): void {
    this.segs = this.d.earlier?.(dir) ?? [];
  }

  start(dir: string, part: number): void {
    if (part === 0) this.segs = [];
    this.parts = {};
    const r = this.d.store.state.recording;
    if (!this.d.enabled()) {
      if (r) r.live = { mode: "off", reason: "live.enabled=false" };
      return;
    }
    if (this.d.missingModels?.()) {
      if (r) r.live = { mode: "off", reason: "models" };
      this.d.log("live: off (models not downloaded yet)");
      return;
    }
    const child = this.d.spawn(dir, part, {
      onEvent: (e) => this.onEvent(e),
      onExit: (c) => {
        if (this.proc !== c) return;
        this.proc = null;
        const rec = this.d.store.state.recording;
        if (rec) {
          rec.live = { mode: "off", reason: "worker exited" };
          this.d.store.changed();
        }
      },
    });
    this.proc = child;
  }

  onEvent(e: LiveEvent): void {
    const r = this.d.store.state.recording;
    if (!r) return;
    if (e.t === "segments") {
      this.segs.push(...e.segments);
      r.live = { ...r.live, latencyMs: e.latencyMs };
      this.d.sendSegments(e.segments);
    } else if (e.t === "lag") {
      r.live = { ...r.live, latencyMs: e.latencyMs };
    } else if (e.t === "partial") {
      // Several per second: straight to the window, no state push.
      if (e.text) this.parts[e.track] = { start: e.start, text: e.text };
      else delete this.parts[e.track];
      this.d.sendPartial({ track: e.track, start: e.start, text: e.text });
      return;
    } else {
      const asr = e.asr ? { cloud: e.asr.cloud, name: e.asr.name } : r.live.asr;
      r.live = { mode: e.mode, reason: e.reason, latencyMs: e.latencyMs ?? r.live.latencyMs, recoversAt: e.recoversAt, asr };
      this.d.log(`live: ${e.mode} (${e.reason ?? ""})`);
    }
    this.d.store.changed();
  }

  /**
   * The worker unloads whisper and exits; a chunk in flight is left to the pipeline.
   * Then forget its text: the next recording sets AppState.recording before start() runs (the capture
   * starts in between), and a window asking getLive then must not get the previous meeting's transcript.
   * Seen while the previous meeting was being processed: the queue's stage updates push state in that gap.
   */
  async stop(): Promise<void> {
    const p = this.proc;
    this.proc = null;
    if (p) {
      const t = setTimeout(() => p.kill(), this.d.killAfterMs ?? 15_000);
      p.stop();
      await p.exited;
      clearTimeout(t);
    }
    this.segs = [];
    this.parts = {};
  }
}
