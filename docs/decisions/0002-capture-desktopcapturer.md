# 0002. Capture with `desktopCapturer` loopback, behind a JSON-lines protocol

**Context.** Two tracks are needed: the user's mic ("Me") and system audio ("Them"). Writing a native helper (ScreenCaptureKit /
CoreAudio tap) is costly and needs signing.

**Decision.** v1 uses `getUserMedia` (mic) + `getDisplayMedia` with `audio: 'loopback'` in a hidden window. The recorder
sits behind a JSON-lines protocol (`src/core/recorder.ts`: `pcm`, `level`, `warn`) **even though v1 runs in-process**.

**Consequences.**
- When `desktopCapturer` hits its limits (notification sounds, Spotify leaking in), it is replaced by a native helper without changing the layers above.
- Loopback captures every sound the machine plays: the app must not play any sound while recording; the user is reminded to turn off music/notifications.
- The mic also records the speakers when no headphones are worn. That echo is removed **after the meeting**, from what speech recognition gets, with the computer's
  track as the reference: a linear filter, then DTLN-aec (MIT), on the device ([design/echo.md](../design/echo.md)). `me.opus` stays as recorded. Not while recording, and
  never through the system's voice processing. Headphones still give the best transcript, so the app keeps asking for them.
- Mic and loopback are two independent streams → their clocks can drift; both go through one 16 kHz `AudioContext` and `aligner.ts`
  pads/drops when drift > 150 ms. Gaps are written as silence so file time = meeting time.
- The mic opens **without** voice processing, so it doesn't fight the call app for the mic.
