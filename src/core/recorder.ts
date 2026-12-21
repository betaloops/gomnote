/**
 * Recorder protocol.
 *
 * The recorder speaks JSON-lines even though v1 implements it in-process with
 * Electron's desktopCapturer (`audio: 'loopback'`). When desktopCapturer's
 * limits bite (notification sounds, no per-app isolation), a native helper can
 * replace it without touching anything above this interface: it writes the
 * same lines to stdout and `JsonlDecoder` (jsonl.ts) turns them back into
 * RecorderMessages for the same RecorderSink (session.ts).
 *
 * PCM payload: float32 little-endian, 16 kHz, mono, `n` samples. Over JSON-lines
 * it follows the header line as raw bytes; in-process it is passed alongside
 * the message.
 *
 * `ms` is meeting time of the first sample, in ms since the session part
 * started. The writer aligns each track to it (pad / drop), see aligner.ts.
 */

export type RecorderTrack = "me" | "them";

export type WarnCode = "no-system-audio" | "device-changed" | "no-mic";

export type RecorderMessage =
  | { t: "pcm"; track: RecorderTrack; ms: number; n: number }
  | { t: "level"; me: number; them: number } // 10×/s, 0..1
  | { t: "warn"; code: WarnCode };

/**
 * Writer contract (implemented by session.ts + opus-writer.ts):
 * - Two Ogg Opus files: me.opus, them.opus.
 * - Flush one Ogg page per second, so a crash or sleep keeps what was captured.
 * - Gaps (startup, pause, device change) are written as SILENCE so file time ==
 *   meeting time; otherwise every downstream timestamp is wrong.
 * - On crash-restart: me.N.opus / them.N.opus, stitched back by `join`.
 * - Clock drift: mic (getUserMedia) and loopback (CoreAudio tap) are
 *   independent streams with no aggregate device to enable drift compensation
 *   on. Sample counts are reconciled against `ms` with pad/drop
 *   (see CLAUDE.md, known pitfall #1).
 */
export interface RecorderSink {
  onMessage(msg: RecorderMessage, pcm?: Float32Array): void;
}

/**
 * Where RecorderMessages come from. The sink (RecordingSession) never knows which:
 *
 * - adapters/recorder/desktop-capturer/: hidden capture window, desktopCapturer + getUserMedia (v1)
 * - adapters/recorder/mock/: plays a WAV/Opus/m4a file as if it were the devices. Chosen by <PREFIX>_AUDIO_MOCK
 *   in the app, `record --mock` in the CLI. Tests and CI go through it, so they exercise the same
 *   recorder → opus → pipeline path as a real meeting.
 * - adapters/recorder/native-helper/: later, a native helper speaking JSON-lines.
 */
export interface RecorderSource {
  readonly label: string;
  /** Start feeding `sink`. `ms` in messages is relative to startEpochMs. Throws if it cannot start. */
  start(sink: RecorderSink, startEpochMs: number): Promise<void>;
  stop(): Promise<void>;
}
