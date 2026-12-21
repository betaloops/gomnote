/**
 * audio-mock: a RecorderSource that plays files instead of the microphone and system audio.
 *
 * Spec (env <PREFIX>_AUDIO_MOCK or `record --mock`):
 *   meeting.m4a              one file → track "them" (the far side); "me" is digital silence
 *   me=a.wav,them=b.opus     one file per track
 *   <session folder>         replay a recorded session (its me.opus + them.opus)
 *
 * Frames of `frameMs` (default 100 ms) are sent per track with `ms` = position in the file,
 * plus a level message per frame. speed 1 = real time (the app, near-live tests); speed 0 =
 * as fast as possible (CLI, tests). Pure Node: no Electron.
 */
import fs from "node:fs";
import path from "node:path";
import { loadAudio } from "../../audio/decode.js";
import type { MeetingLanguage } from "../../../core/asr.js";
import type { Pcm } from "../../../core/types.js";
import type { RecorderSink, RecorderTrack, RecorderSource } from "../../../core/recorder.js";
import { RecordingSession } from "../session.js";
import { levelOf } from "../../../domain/recorder/level.js";

const RATE = 16000;

export type MockSpec = Partial<Record<RecorderTrack, string>>;

export function parseMockSpec(spec: string): MockSpec {
  const s = spec.trim();
  if (!s) throw new Error("audio-mock: empty spec");
  if (/^(me|them)=/.test(s)) {
    const out: MockSpec = {};
    for (const part of s.split(",")) {
      const m = /^(me|them)=(.+)$/.exec(part.trim());
      if (!m) throw new Error(`audio-mock: bad part "${part}" (expected me=<file> or them=<file>)`);
      out[m[1] as RecorderTrack] = m[2]!;
    }
    return out;
  }
  if (fs.existsSync(s) && fs.statSync(s).isDirectory()) {
    const out: MockSpec = {};
    for (const t of ["me", "them"] as const) {
      const f = path.join(s, `${t}.opus`);
      if (fs.existsSync(f)) out[t] = f;
    }
    if (!out.me && !out.them) throw new Error(`audio-mock: no me.opus / them.opus in ${s}`);
    return out;
  }
  return { them: s };
}

export interface MockOptions {
  /** 1 = real time; 0 = as fast as possible; 2 = twice real time, … */
  speed?: number;
  frameMs?: number;
  /** Injectable for tests. */
  load?: (file: string) => Promise<Pcm>;
}

export class MockFileSource implements RecorderSource {
  private pcm: Partial<Record<RecorderTrack, Float32Array>> = {};
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;
  private endResolve!: () => void;
  /** Resolves when the whole file has been sent (or the source was stopped). */
  readonly ended = new Promise<void>((r) => (this.endResolve = r));
  /** Meeting time sent so far, in ms. */
  sentMs = 0;

  constructor(
    private readonly spec: MockSpec,
    private readonly o: MockOptions = {},
  ) {}

  get label(): string {
    return `mock(${Object.entries(this.spec)
      .map(([t, f]) => `${t}=${path.basename(f!)}`)
      .join(",")})`;
  }

  get durationMs(): number {
    return Math.max(0, ...Object.values(this.pcm).map((p) => (p!.length / RATE) * 1000));
  }

  async start(sink: RecorderSink, startEpochMs: number): Promise<void> {
    const load = this.o.load ?? loadAudio;
    for (const [t, f] of Object.entries(this.spec) as [RecorderTrack, string][]) this.pcm[t] = (await load(f)).samples;
    const speed = this.o.speed ?? 1;
    const frameN = Math.round(((this.o.frameMs ?? 100) / 1000) * RATE);
    const total = Math.ceil(Math.max(...Object.values(this.pcm).map((p) => p!.length)) / frameN);
    let k = 0;

    const send = (until: number) => {
      for (; k < until && k < total && !this.stopped; k++) {
        const ms = Math.round((k * frameN * 1000) / RATE);
        const lv: Record<RecorderTrack, number> = { me: 0, them: 0 };
        for (const t of ["me", "them"] as const) {
          const src = this.pcm[t];
          // A track without a file is digital silence, as a real device would still deliver frames.
          const frame = src ? src.slice(k * frameN, (k + 1) * frameN) : new Float32Array(frameN);
          if (!frame.length) continue;
          sink.onMessage({ t: "pcm", track: t, ms, n: frame.length }, frame);
          lv[t] = levelOf(frame);
        }
        sink.onMessage({ t: "level", me: lv.me, them: lv.them });
        this.sentMs = Math.round(((k + 1) * frameN * 1000) / RATE);
      }
      if (k >= total || this.stopped) this.finish();
    };

    if (speed <= 0) {
      // Yield to the event loop now and then so stop() and I/O still run.
      const step = () => {
        send(k + 500);
        if (k < total && !this.stopped) this.timer = setTimeout(step, 0);
      };
      step();
      return;
    }
    const t0 = Date.now();
    const tickMs = Math.max(10, (this.o.frameMs ?? 100) / speed / 2);
    this.timer = setInterval(() => send(Math.floor(((Date.now() - t0) * speed * RATE) / 1000 / frameN)), tickMs);
    void startEpochMs; // ms are relative to the session start, which is when start() is called
  }

  private finish(): void {
    if (this.timer) {
      clearInterval(this.timer);
      clearTimeout(this.timer);
    }
    this.timer = null;
    this.endResolve();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.finish();
  }
}

/** audio-mock → RecordingSession → stopped session folder. Used by `record --mock` and tests. */
export async function recordMock(
  root: string,
  spec: string,
  o: { speed: number; language?: MeetingLanguage; title?: string; terms: string[]; load?: MockOptions["load"] },
  log: (m: string) => void = () => {},
): Promise<string> {
  const src = new MockFileSource(parseMockSpec(spec), { speed: o.speed, load: o.load });
  const rec = RecordingSession.create(root, { terms: o.terms, language: o.language, title: o.title, fsync: false });
  await src.start(rec, rec.startEpochMs);
  log(`record: ${src.label} → ${rec.dir} (speed ${o.speed || "max"})`);
  await src.ended;
  // Faster than real time: the session ends at the file's length, not at the wall clock.
  const meta = rec.stop(o.speed === 1 ? Date.now() : rec.startEpochMs + src.sentMs);
  log(`record: ${(src.sentMs / 1000).toFixed(1)}s, align ${JSON.stringify(meta.align)}`);
  return rec.dir;
}
