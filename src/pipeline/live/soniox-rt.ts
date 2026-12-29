/**
 * Real-time transcript with Soniox: when `asr.engine` is "soniox"
 * and `asr.soniox.realtime`, the live worker streams both tracks to the WebSocket API instead of
 * near-live chunks.
 *
 *   me.opus / them.opus (growing, 1 page/s) → OpusTailDecoder → PCM s16le → WebSocket (one per track)
 *   ← tokens: final (never change) + non-final (replaced on every message)
 *
 * - Final tokens become segments at a sentence end or an endpoint (`<end>`, a pause), ~2–5 s after
 *   speech. They go to live.jsonl as "chunk" lines whose [start, end] is the audio Soniox has
 *   finalized, so the post-meeting pipeline keeps them and transcribes only what is not covered
 *   (a dropped connection, the tail at stop) with the async API.
 * - Non-final tokens (plus finals not yet closed into a segment) are the tentative text the app
 *   shows dimmed and rewrites on every update ("partial" events). They are never written to disk.
 * - Times: Soniox counts ms from the first sample of a connection; the connection remembers which
 *   track second that was (`baseSec`). Recorder gaps are silence in the file, so track time is
 *   meeting time (+ the part's offset).
 * - A dropped connection reconnects with backoff from the current position (the backlog is left
 *   to the post-meeting pass); meanwhile the state is "degraded", shown in the app, never silent.
 * - Tầng 3 (lexicon) on what the app shows, not on live.jsonl (same rule as near-live). Likewise the
 *   tentative names from saved voices (adapters/speaker/live.ts), added in order through one promise chain.
 *
 * Cost: both tracks are streamed for the whole recording (Soniox bills streamed audio).
 */
import { OpusTailDecoder } from "../../adapters/audio/opus-tail.js";
import { resolveModelPath } from "../../adapters/models/registry.js";
import { SileroStream, VAD_FRAME_SEC } from "../../adapters/vad/silero.js";
import {
  openRtSocket,
  parseRtMessage,
  RT_KEEPALIVE_MS,
  RT_SAMPLE_RATE as RATE,
  RtTranscript,
  rtStreamConfig,
  sendRtAudio,
  sendRtEnd,
  sendRtKeepalive,
  sonioxRtKey,
  toPcm16,
} from "../../adapters/asr/soniox/realtime.js";
import { describeAsr } from "../../adapters/asr/engine.js";
import type { Config } from "../../core/config.js";
import type { RecorderTrack } from "../../core/recorder.js";
import type { LiveEvent, LiveOptions } from "../../core/live.js";
import { TRACKS } from "../../adapters/recorder/session.js";
import { partFile, readSession } from "../../adapters/storage/sessions.js";
import type { Segment } from "../../core/types.js";
import { appendLive } from "./store.js";
import { LiveTerms } from "./terms.js";
import { sleep } from "./sleep.js";
import { doubtsOf } from "../../domain/asr/confidence.js";
import { partOffsetMs } from "../../domain/recorder/parts.js";
import { LiveVoiceTagger } from "../../adapters/speaker/live.js";
import { t as tr } from "../../core/i18n/index.js";

const RECONNECT_MS = [2000, 5000, 10_000, 30_000, 60_000];

/**
 * Opens/closes a track's stream on speech (pure; VAD probabilities in, decisions out).
 * Speech = `minSpeechSec` of consecutive frames above `threshold`. The track counts as idle
 * once `idleSec` passed since the last speech frame.
 */
export class SpeechGate {
  /** Track second of the last speech frame; -Infinity before any speech. */
  lastSpeechSec = -Infinity;
  private run = 0;
  private frames = 0;

  constructor(private readonly o: { threshold: number; minSpeechSec: number; idleSec: number; frameSec: number }) {}

  push(probs: ArrayLike<number>): void {
    for (let i = 0; i < probs.length; i++) {
      this.frames++;
      if (probs[i]! >= this.o.threshold) {
        this.run++;
        if (this.run * this.o.frameSec >= this.o.minSpeechSec) this.lastSpeechSec = this.frames * this.o.frameSec;
      } else this.run = 0;
    }
  }

  /** Track second up to which VAD has looked. */
  get atSec(): number {
    return this.frames * this.o.frameSec;
  }

  /** Speech within the idle window: the stream should be open. */
  wantsOpen(): boolean {
    return this.atSec - this.lastSpeechSec < this.o.idleSec;
  }
}

/** A read shorter than this is never a backlog, whatever rtMaxLagSec says (a worker hiccup of a few seconds). */
const BACKLOG_MIN_SEC = 10;

/**
 * Guards of a real-time stream (pure). Seen in a real meeting: at stop the recorder padded a whole meeting at once, the file
 * grew by ~100 s per read, each read was sent, counted as Soniox lag and the stream restarted at once, before the old
 * one had closed: 38 restarts in 15 s, then Soniox's concurrent-stream limit (429), and the app waited at stop.
 */
export const rtGuard = {
  /** One read brought this much audio: a backlog (gap padded at once, worker started late), not live audio. Not sent. */
  backlog: (readSec: number, maxLagSec: number): boolean => readSec > Math.max(maxLagSec, BACKLOG_MIN_SEC),
  /** Soniox is behind, and the stream has been open long enough for that to mean something. */
  restart: (lagSec: number, openSec: number, maxLagSec: number): boolean => lagSec > maxLagSec && openSec >= maxLagSec,
};

interface Conn {
  ws: WebSocket;
  rt: RtTranscript;
  open: boolean;
  /** Audio produced while the socket was connecting, sent on open. */
  queue: Buffer[];
  lastSendAt: number;
  finished: Promise<void>;
  /** We are closing it (stop), as opposed to the server or the network. */
  closing: boolean;
  id: number;
  /** Wall clock when the socket opened (0 = never), and segments it produced: live.log stats. */
  openedAt: number;
  segments: number;
  /** Resolves in onclose (after the last deliver), so stop can log the stats last. */
  closed: Promise<void>;
}

interface TrackState {
  track: RecorderTrack;
  tail: OpusTailDecoder;
  samples: number;
  conn: Conn | null;
  failures: number;
  /** Soniox progress, for the periodic diagnostic line in live.log. */
  procMs: number;
  finalMs: number;
  lastDiagAt: number;
  lastLagAt: number;
  restarts: number;
  retryAt: number;
  error: string | null;
  partialText: string;
  segN: number;
  /** "me" with rtIdleCloseMeSec: VAD-gated stream (closed while silent). */
  gate: {
    vad: SileroStream;
    gate: SpeechGate;
    preroll: Float32Array[];
    prerollLen: number;
    /** Streams opened, those without any text (VAD opened on noise?), total seconds open (billed). */
    opened: number;
    empty: number;
    openSec: number;
  } | null;
  /** Streams being ended (idle close), awaited at stop. */
  ending: Set<Conn>;
  /** A stream dropped (restart, backlog) has not closed yet: no new one until it has (Soniox limits concurrent streams). */
  dropping: Conn | null;
}

export async function runSonioxLive(
  cfg: Config,
  dir: string,
  o: LiveOptions,
  emit: (e: LiveEvent) => void,
  log: (m: string) => void,
  signal: AbortSignal,
): Promise<void> {
  const c = cfg.asr.soniox;
  const key = sonioxRtKey(cfg);
  const meta = readSession(dir);
  const part = o.part ?? Math.max(...meta.parts.map((p) => p.n));
  const partInfo = meta.parts.find((p) => p.n === part);
  if (!partInfo) throw new Error(`live: no part ${part} in ${dir}`);
  const partStartEpoch = partInfo.startEpochMs;
  const offsetSec = partOffsetMs(meta.parts, part) / 1000;
  // Tags picked while recording: the lexicon on what the app shows, and the context of streams opened after.
  const sessionTerms = new LiveTerms(cfg, dir, log);
  const glossary = cfg.asr.usePrompt && c.useGlossary; // off by default, see config.ts
  const streamConfig = () => {
    sessionTerms.refresh();
    return rtStreamConfig(cfg, glossary ? { terms: sessionTerms.sessionTerms, text: sessionTerms.prompt } : undefined);
  };
  const lexicon = () => {
    sessionTerms.refresh();
    return sessionTerms.lexicon;
  };

  let mode: "realtime" | "degraded" | null = null;
  let modeReason = "";
  const setState = (m: "realtime" | "degraded", reason: string) => {
    if (m === mode && reason === modeReason) return;
    mode = m;
    modeReason = reason;
    appendLive(dir, { t: "state", mode: m, reason, at: Date.now() });
    emit({ t: "state", mode: m, reason, asr: describeAsr(cfg) });
    log(`live: ${m} (${reason})`);
  };
  if (!key) {
    setState("degraded", `soniox: ${tr("no API key ({env})", { env: c.apiKeyEnv })}`);
    await new Promise<void>((r) => (signal.aborted ? r() : signal.addEventListener("abort", () => r())));
    return;
  }

  const tracks: TrackState[] = TRACKS.map((track) => ({
    track,
    tail: new OpusTailDecoder(partFile(dir, track, part)),
    samples: 0,
    conn: null,
    failures: 0,
    procMs: 0,
    finalMs: 0,
    lastDiagAt: 0,
    lastLagAt: 0,
    restarts: 0,
    retryAt: 0,
    error: null,
    partialText: "",
    segN: 0,
    gate: null,
    ending: new Set<Conn>(),
    dropping: null,
  }));
  // Audio before the detected speech, sent first. Detection lags ~2 s (1 s opus pages + VAD's
  // minimum speech); with 1 s the first word was lost on both openings in the test.
  const PREROLL_SAMPLES = 3 * RATE;
  if (c.rtIdleCloseMeSec > 0) {
    const me = tracks.find((t) => t.track === "me");
    if (me) {
      me.gate = {
        vad: await SileroStream.create(resolveModelPath("silero-vad", cfg.paths.modelsDir)),
        gate: new SpeechGate({
          threshold: cfg.vad.threshold,
          minSpeechSec: cfg.vad.minSpeechMs / 1000,
          idleSec: c.rtIdleCloseMeSec,
          frameSec: VAD_FRAME_SEC,
        }),
        preroll: [],
        prerollLen: 0,
        opened: 0,
        empty: 0,
        openSec: 0,
      };
    }
  }
  let connSeq = 0;
  const voices = await LiveVoiceTagger.create(cfg, offsetSec, log);
  /** Naming is async (embeddings); segments still reach the app in the order Soniox closed them. */
  let shownChain: Promise<void> = Promise.resolve();

  const updateState = () => {
    const bad = tracks.find((t) => t.error);
    if (bad) setState("degraded", `soniox: ${bad.error}`);
    // A gated track with no stream is idle (silent mic), not a failure.
    else if (tracks.every((t) => t.conn?.open || (t.gate && !t.conn))) setState("realtime", "soniox");
  };

  const emitPartial = (ts: TrackState) => {
    const p = ts.conn?.rt.partial() ?? null;
    const text = p?.text ?? "";
    if (text === ts.partialText) return;
    ts.partialText = text;
    const lex = lexicon();
    emit({ t: "partial", track: ts.track, start: p ? offsetSec + p.start : 0, text: lex && text ? lex.correctText(text).text : text });
  };

  const deliver = (ts: TrackState, r: ReturnType<RtTranscript["push"]>, conn: Conn) => {
    if (!r.covered) return;
    conn.segments += r.segments.length;
    const segments: Segment[] = r.segments.map((s) => {
      const doubt = doubtsOf(s.words);
      return {
        id: `${ts.track}-R${part}-${conn.id}-${String(ts.segN++).padStart(4, "0")}`,
        track: ts.track,
        start: offsetSec + s.start,
        end: offsetSec + s.end,
        text: s.text.trim(),
        words: s.words?.map((w) => ({ text: w.text, start: offsetSec + w.start, ...(w.p !== undefined ? { p: w.p } : {}) })),
        ...(doubt ? { doubt } : {}),
      };
    });
    const now = Date.now();
    const capturedAt = partStartEpoch + r.covered.end * 1000;
    const latencyMs = segments.length ? Math.max(0, now - (partStartEpoch + r.segments[r.segments.length - 1]!.end * 1000)) : 0;
    appendLive(dir, {
      t: "chunk",
      track: ts.track,
      part,
      start: offsetSec + r.covered.start,
      end: offsetSec + r.covered.end,
      capturedAt,
      doneAt: now,
      latencyMs,
      segments,
      // No VAD here: the text Soniox finalized is the speech (never a "weak chunk" to redo).
      speechSec: segments.reduce((a, s) => a + (s.end - s.start), 0),
    });
    if (!segments.length) return;
    const lex = lexicon();
    const shown = lex ? lex.apply(segments).segments : segments;
    shownChain = shownChain
      .then(async () => emit({ t: "segments", segments: voices ? await voices.tag(shown) : shown, latencyMs }))
      .catch((e: Error) => log(`live: segments not shown: ${e.message}`));
  };

  const send = (conn: Conn, b: Buffer) => {
    sendRtAudio(conn.ws, b);
    conn.lastSendAt = Date.now();
  };

  /** `startSample`: track sample of the first audio this stream gets (earlier than now with a preroll). */
  const connect = (ts: TrackState, startSample = ts.samples) => {
    const id = ++connSeq;
    const ws = openRtSocket(c.rtUrl, key);
    let resolveFinished!: () => void;
    let resolveClosed!: () => void;
    const conn: Conn = {
      ws,
      rt: new RtTranscript(startSample / RATE),
      open: false,
      queue: [],
      lastSendAt: Date.now(),
      finished: new Promise<void>((r) => (resolveFinished = r)),
      closing: false,
      id,
      openedAt: 0,
      segments: 0,
      closed: new Promise<void>((r) => (resolveClosed = r)),
    };
    ts.conn = conn;
    ts.procMs = 0;
    ts.finalMs = 0;
    ws.onopen = () => {
      ws.send(JSON.stringify(streamConfig()));
      conn.open = true;
      conn.openedAt = Date.now();
      for (const b of conn.queue.splice(0)) send(conn, b);
      conn.lastSendAt = Date.now();
      log(`live: soniox ${ts.track} connected (#${id}, from ${(offsetSec + conn.rt.baseSec).toFixed(1)}s)`);
    };
    ws.onmessage = (m) => {
      const j = parseRtMessage(m.data);
      if (!j) return;
      if (j.error_code) {
        ts.error = `${j.error_type ?? j.error_code}: ${j.error_message ?? ""}`.trim();
        log(`live: soniox ${ts.track} error ${j.error_code} ${ts.error}`);
        return; // the server closes the socket next
      }
      if (ts.error === null) ts.failures = 0;
      ts.procMs = j.total_audio_proc_ms ?? ts.procMs;
      ts.finalMs = j.final_audio_proc_ms ?? ts.finalMs;
      deliver(ts, j.finished ? conn.rt.flush(j.final_audio_proc_ms) : conn.rt.push(j.tokens ?? [], j.final_audio_proc_ms), conn);
      emitPartial(ts);
      if (j.finished) resolveFinished();
      else if (!mode || mode === "degraded") updateState();
    };
    ws.onerror = () => {
      /* onclose follows with the code */
    };
    ws.onclose = (e) => {
      // Whatever Soniox finalized is kept; non-finals of a dropped connection are lost (the pipeline redoes that time).
      deliver(ts, conn.rt.flush(), conn);
      resolveFinished();
      if (ts.conn === conn) ts.conn = null;
      streamStats(ts, conn);
      resolveClosed();
      if (conn.closing) return;
      ts.error ??= tr("connection closed ({code})", { code: `${e.code}${e.reason ? ` ${e.reason}` : ""}` });
      const wait = RECONNECT_MS[Math.min(ts.failures, RECONNECT_MS.length - 1)]!;
      ts.failures++;
      ts.retryAt = Date.now() + wait;
      log(`live: soniox ${ts.track} closed (${ts.error}), retry in ${wait / 1000}s`);
      emitPartial(ts);
      updateState();
    };
  };

  /**
   * Gated track: one line per stream, so VAD openings on noise (a stream Soniox heard no words
   * in, billed for nothing) can be counted in live.log.
   */
  const streamStats = (ts: TrackState, conn: Conn) => {
    const g = ts.gate;
    if (!g || !conn.openedAt) return;
    const sec = (Date.now() - conn.openedAt) / 1000;
    g.opened++;
    g.openSec += sec;
    if (!conn.segments) g.empty++;
    log(
      `live: soniox ${ts.track} stream #${conn.id} ended: open ${sec.toFixed(1)}s, ${conn.segments} segment(s)` +
        (conn.segments ? "" : " - no text (VAD opened on noise?)"),
    );
  };

  /**
   * Stop using a stream now (Soniox behind, or a backlog): keep what it finalized, close it. The next stream opens
   * from the current position on the next audio, once this one has closed (at most 3 s).
   */
  const dropStream = (ts: TrackState, conn: Conn) => {
    conn.closing = true;
    conn.ws.close();
    deliver(ts, conn.rt.flush(ts.finalMs), conn);
    ts.conn = null;
    ts.dropping = conn;
    const done = () => {
      clearTimeout(t);
      if (ts.dropping === conn) ts.dropping = null;
    };
    const t = setTimeout(done, 3000);
    void conn.closed.then(done);
    emitPartial(ts);
  };

  /** Audio not sent (a backlog): counted, so the next stream's times stay right; VAD sees it as silence. */
  const skipBacklog = (ts: TrackState, n: number) => {
    log(
      `live: soniox ${ts.track} ${(n / RATE).toFixed(0)}s of audio at once (a gap padded by the recorder?), not sent; the post-meeting pass has it`,
    );
    if (ts.conn) dropStream(ts, ts.conn);
    ts.samples += n;
    const g = ts.gate;
    if (g) {
      g.gate.push(new Float32Array(Math.floor(n / (VAD_FRAME_SEC * RATE))));
      g.preroll = [];
      g.prerollLen = 0;
    }
  };

  /** End a stream gracefully (silence): last finals arrive, then it closes; no reconnect. */
  const endStream = (ts: TrackState, conn: Conn) => {
    conn.closing = true;
    if (ts.conn === conn) ts.conn = null;
    ts.ending.add(conn);
    if (conn.open) sendRtEnd(conn.ws);
    void Promise.race([conn.finished, new Promise((r) => setTimeout(r, 8000))]).then(() => {
      conn.ws.close();
      ts.ending.delete(conn);
    });
    emitPartial(ts);
  };

  /**
   * VAD-gated track: open on speech (with 3 s preroll), close after rtIdleCloseMeSec of silence.
   * Returns true when it handled this audio (stream closed, or just opened with the audio queued).
   */
  const gated = async (ts: TrackState, pcm: Float32Array, now: number): Promise<boolean> => {
    const g = ts.gate!;
    if (pcm.length) {
      g.gate.push(await g.vad.push(pcm));
      g.preroll.push(pcm);
      g.prerollLen += pcm.length;
      while (g.preroll.length > 1 && g.prerollLen - g.preroll[0]!.length >= PREROLL_SAMPLES) g.prerollLen -= g.preroll.shift()!.length;
    }
    const conn = ts.conn;
    if (conn && !g.gate.wantsOpen()) {
      log(`live: soniox ${ts.track} silent ${c.rtIdleCloseMeSec}s, closing stream #${conn.id} (opens again on speech)`);
      endStream(ts, conn);
      ts.samples += pcm.length;
      updateState();
      return true;
    }
    if (!conn && g.gate.wantsOpen() && now >= ts.retryAt && !ts.dropping && pcm.length) {
      ts.error = null;
      ts.samples += pcm.length;
      const pre = g.preroll.splice(0);
      const startSample = ts.samples - g.prerollLen;
      g.prerollLen = 0;
      connect(ts, startSample);
      for (const b of pre) ts.conn!.queue.push(toPcm16(b));
      log(`live: soniox ${ts.track} speech at ${(offsetSec + g.gate.lastSpeechSec).toFixed(1)}s, opening stream #${ts.conn!.id}`);
      return true;
    }
    if (!conn) {
      ts.samples += pcm.length; // silent and closed: nothing sent, nothing billed
      if (!g.gate.wantsOpen() && ts.error) {
        ts.error = null; // a failure while silent is not worth a banner; the next speech retries
        updateState();
      }
      return true;
    }
    return false;
  };

  // "me" with a gate starts closed: it opens on the first speech.
  for (const ts of tracks) if (!ts.gate) connect(ts);
  try {
    while (!signal.aborted) {
      const now = Date.now();
      for (const ts of tracks) {
        const pcm = ts.tail.read();
        await voices?.push(ts.track, pcm);
        if (rtGuard.backlog(pcm.length / RATE, c.rtMaxLagSec)) {
          skipBacklog(ts, pcm.length);
          continue;
        }
        if (ts.gate && (await gated(ts, pcm, now))) continue;
        // Reconnect only with audio to send: a socket that gets none is closed by Soniox ("No audio received").
        if (!ts.conn && now >= ts.retryAt && !ts.dropping && pcm.length) {
          ts.error = null; // shown again if this attempt fails too
          connect(ts);
        }
        const conn = ts.conn;
        if (pcm.length) {
          // Audio while disconnected is not sent: the post-meeting pass transcribes that time.
          if (conn) {
            const b = toPcm16(pcm);
            if (conn.open) send(conn, b);
            else conn.queue.push(b);
          }
          ts.samples += pcm.length;
        } else if (conn?.open && now - conn.lastSendAt >= RT_KEEPALIVE_MS) {
          sendRtKeepalive(conn.ws); // no audio for a while
          conn.lastSendAt = now;
        }
      }
      let worstLag = 0;
      for (const ts of tracks) {
        const conn = ts.conn;
        if (!conn?.open) continue;
        const sent = ts.samples / RATE - conn.rt.baseSec;
        const lag = sent - ts.procMs / 1000;
        worstLag = Math.max(worstLag, lag);
        if (now - ts.lastDiagAt >= 10_000) {
          ts.lastDiagAt = now;
          log(
            `live: soniox ${ts.track} sent ${sent.toFixed(1)}s, processed ${(ts.procMs / 1000).toFixed(1)}s, final ${(ts.finalMs / 1000).toFixed(1)}s`,
          );
        }
        // Soniox fell behind: keep what it finalized, drop the backlog, start again from now (rtGuard).
        if (rtGuard.restart(lag, (now - conn.openedAt) / 1000, c.rtMaxLagSec)) {
          ts.restarts++;
          log(
            `live: soniox ${ts.track} ${lag.toFixed(0)}s behind, reconnecting from now (restart ${ts.restarts}); skipped audio goes to the post-meeting pass`,
          );
          dropStream(ts, conn);
        }
      }
      if (tracks.some((t) => now - t.lastLagAt >= 5000)) {
        for (const t of tracks) t.lastLagAt = now;
        emit({ t: "lag", latencyMs: Math.round(worstLag * 1000) });
      }
      updateState();
      await sleep(o.pollMs !== undefined ? Math.min(o.pollMs, 250) : 250, signal);
    }
  } finally {
    // Stop: send what is left, end each stream (empty text frame), wait for the last finals.
    await Promise.all(
      tracks.map(async (ts) => {
        const conn = ts.conn;
        const pcm = ts.tail.read();
        await voices?.push(ts.track, pcm);
        ts.tail.close();
        await ts.gate?.vad.release();
        const closed = (e: Conn) => Promise.race([e.closed, new Promise((r) => setTimeout(r, 2000))]);
        if (!conn) {
          await Promise.all([...ts.ending].map((e) => Promise.race([e.finished, new Promise((r) => setTimeout(r, 8000))])));
          await Promise.all([...ts.ending].map(closed));
          return;
        }
        conn.closing = true;
        if (conn.open) {
          if (pcm.length) send(conn, toPcm16(pcm));
          sendRtEnd(conn.ws);
          await Promise.race([conn.finished, new Promise((r) => setTimeout(r, 8000))]);
        }
        conn.ws.close();
        await closed(conn);
      }),
    );
    await shownChain;
    await voices?.release();
    for (const ts of tracks) {
      const g = ts.gate;
      if (!g) continue;
      const rec = ts.samples / RATE;
      log(
        `live: soniox ${ts.track} summary: ${g.opened} stream(s), ${g.empty} without text, ` +
          `open ${g.openSec.toFixed(0)}s of ${rec.toFixed(0)}s recorded (${rec ? Math.round((100 * g.openSec) / rec) : 0}%)`,
      );
    }
    log("live: stopped");
  }
}
