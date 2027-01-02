# Recorder (step 2)

Recording 2 Opus tracks, capture sources, audio-mock. Protocol: CLAUDE.md "Recorder protocol".

Design notes: how this part works and why.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Modules

- `src/adapters/recorder/` (+ `domain/recorder/aligner.ts`) — step 2 does not depend on Electron: `session.ts` (`RecordingSession` = RecorderSink; the session folder
  and `session.json` are read/written through `adapters/storage/sessions.ts`), `opus-writer.ts` (Ogg Opus, 1 page/second + fsync), `aligner.ts` (pad/drop by `ms`),
  `join.ts` (stitches `me.N.opus` at packet level), `native-helper/jsonl.ts` (transport for a future native helper),
  `desktop-capturer/` (`DesktopCaptureSource`: the real source via the capture window; the only adapter that imports `electron`, used only by `electron/`),
  `mock/` (audio-mock). The source interface `RecorderSource` is in `core/recorder.ts`; the audio level (`levelOf`) is in `domain/recorder/level.ts`.

## Sources

- `core/recorder.ts` (`RecorderSource`) + `adapters/recorder/mock/mock-source.ts` (audio-mock, `recordMock`).

## The `ms` clock (renderer `capture.ts`)

- `ms` = the audio clock anchored to **`Date.now()`**, the same clock as main's `startEpochMs`. Do not use
  `performance.timeOrigin + performance.now()`: on macOS that clock stops while the machine sleeps. Seen with that clock: app opened at 17:10,
  machine slept ~3h, the 2 meetings after that (1h05' and 31s) had negative `ms` for the whole meeting → the aligner dropped 100% (`align.*.drops` ≈ 10 × seconds),
  the files held only silence, the notes said "No speech was recognized.". The audio was lost for good, not recoverable.
  How to recognize it: `dropSamples` ≈ meeting length × 16000.
- Large pads must be fast: `stop()` → `padTo` writes the silence fill × 2 tracks synchronously on main (a mid-meeting pad after sleep does the same).
  `OpusTrackWriter` reuses the silence packet when the encoder produces 2 identical packets in a row (from the 3rd frame; dropped once real audio arrives),
  `OggOpusFile` fsyncs at most 2 times per real-clock second (during normal recording still every page). Measured (M1, 1 track, 3944 s of silence): 0.06 s.
  Encoding every frame + fsync on every page took 55 s (fsync ~19 s): pressing Stop **froze the app for ~2 minutes**.

## Opening the devices

- `capture.ts` opens system audio (loopback) and the mic **side by side**: one after the other, the second one's first words were silence in the file. `getDisplayMedia` is called first: it needs the
  user activation that `executeJavaScript(…, true)` gives, which does not last.
- `getDisplayMedia` must be given a video too (16×16, unused) and resolves with its first frame, one frame interval later; the sound waits for that. Asked for 1 frame a second, loopback took a full second to
  open and the other side's first second was lost; at 5 it takes about 30 ms, with the same CPU use (measured on an M1). Do not lower it.
- System audio is opened with Chromium's default processing (echo cancellation, noise suppression, gain control all on), unlike the mic. It changes the level a lot: a quiet far side is made as loud as
  a normal one. Turned off, tried on one synthetic passage: recognition the same at normal level, slightly worse when quiet (the gain helps whisper), echo removal after the meeting the same. So it stays on.
  Not measured yet on real calls.
- The permission check (`probeSystemAudio`) stays at 1 frame a second: a refusal shows as a track that ends, and that second gives it time to. Not tried faster.
- `RecordingController.start` tells the window of the meeting before the devices are open (`recording` set, `busy: "starting"`), so the recording screen opens at once and says "Opening the mic…" until
  both are. If they cannot be opened, the window goes back to where the user was and says why.
- Not tried yet: a Bluetooth headset, whose output changes when its mic opens.

## Stop, continue

- Stop only stops: the mic is released, the files are closed, `session.json` is `stopped`. Nothing is made of it until the user presses "Create notes",
  however long that takes (a lunch, the computer closed, the app quit): there is no countdown. There is no pause: stop + continue does the same, with the mic off.
- "Continue recording" (`RecordingSession.resume`, `MeetingService.continueRecording`) records a new part into the same folder. Allowed while the meeting is
  `stopped`, recorded on this computer, without notes and not in the queue; not after there are notes.
- **Two kinds of gap** (`domain/recorder/parts.ts`). After a crash the meeting went on, so the gap counts and `join` writes silence. A break after a stop is
  not part of the meeting: the part gets `offsetMs` in `session.json` = where the one before it ended. The clock, the live transcript, the joined file and the player all use it, so an hour's
  lunch is not an hour of silence to play, store or send to a cloud speech service.
- A part without an end (a crash) gets it from its audio (`closeOpenParts`), or the meeting would look shorter than it is.
- If continuing fails (no mic), the meeting stays `stopped` with what it had.

## Disk full

- Both tracks take about 30 MB an hour. `RecordingController` (`app/recording.ts`) looks at the free space of the recordings folder: under 200 MB a recording does not start, under 500 MB a banner
  warns (`low-disk`: only in `AppState`, never in `session.json`), under 50 MB the recording stops by itself, checked every 10 s. It stops while there is still room to close the files and write `session.json`.
- A write that fails anyway (the disk fills within seconds, the drive is unplugged) stops the recording too. `OggOpusFile` cuts the half-written page off and nothing is written after it: with a page missing in the
  middle, every later timestamp would be wrong. The part ends where its audio does (`closeOpenParts`), like after a crash.
- The meeting is then `stopped`: "Continue recording" works once there is space. The user is told by a silent notification and in the window.
- If even `session.json` cannot be written, it keeps saying `recording`: tried again every 10 s until there is room (`saveLater`), and the next launch asks about it, like after a crash. The app itself can
  always record again.
- Tried on a small disk image filled by another program while recording (macOS).

## audio-mock

**audio-mock.** `MockFileSource` (`adapters/recorder/mock/mock-source.ts`) implements `RecorderSource` and plays a WAV/Opus/m4a file instead of a device:
1 file → track `them` (track `me` is digital silence), `me=…,them=…`, or a session folder for replay. Selected with
`GOMNOTE_AUDIO_MOCK` (app; requires `GOMNOTE_RECORDINGS_DIR` too, so it never mixes into real meetings) or
`record --mock` (CLI). Tests and CI go through it: the same recorder → aligner → opus → session path as a real meeting.
The app gets its source through `RecorderSource` and does not know whether it is desktopCapturer or a file.
