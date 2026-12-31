# Echo of the speakers

Without headphones the mic also records what the speakers play. How that is found and taken out before speech recognition.

Design notes: how this part works and why.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/) ([ADR 0002](../decisions/0002-capture-desktopcapturer.md)).

## What goes wrong without it

- The other side's words turn up a second time, as "Me".
- **Where both talk at once, the user's own words are lost**: whisper writes the louder voice. So dropping the duplicate "Me" lines afterwards is not enough.

## When

- After the meeting, as the first step of making notes: `pipeline/stages/echo.ts`, before whisper is loaded. Needs both tracks; an imported file has none.
- The recording is never changed: `me.opus` stays as recorded, only what speech recognition gets is cleaned. Running it again always starts from the original.
- The mic is not cleaned while recording, and the mic is still opened without any voice processing (mandatory rule 1 in CLAUDE.md): the call app must not notice us.
  So the live transcript may still show the other side as "Me". That is gone once there are notes.
- When echo was removed, the mic is transcribed again whole: near-live heard it with the echo. The computer's side keeps its near-live text. With a cloud speech model
  this means the mic is sent, and billed, again.
- `sharedMic` ([speakers.md](speakers.md#several-people-on-one-mic)): voices on a shared mic are told apart on the cleaned mic, or the other side would be found there too.
- Never fatal. No model file, or an error: the mic as recorded, and the note has the headphones warning. The notes queue does not wait for the model to download.
- `echo.enabled: false` in `config.json` turns it off.

## Finding it

`adapters/echo/cancel.ts` `echoBlocks`, minute by minute, because headphones come on and off and the delay moves (a new output device, the aligner):

1. **Delay** (`domain/echo/delay.ts`, GCC-PHAT): the lag at which the two tracks match. Two tracks with nothing in common have no lag that stands out (`echo.minPeak`).
2. **Loud enough** (`echo.aboveNoiseDb`): the echo against the mic's own noise, the quietest tenth of that minute. **Not a fixed level**: Silero hears speech however faint in a quiet
   room, and stops hearing it once it is under the noise. Headphones leak a little and do show a clear delay; cleaning that gains nothing and now and then takes a short sound of the user.
3. A minute with under 5 s of sound from the computer cannot tell (a filter fits anything that short, so the level comes out far too high): it goes with the nearest one that can.

With headphones this look is all it costs, some seconds for an hour.

## Taking it out

Per minute that has echo, only around the computer's sound; everywhere else the mic is bit for bit as recorded:

1. **Linear filter** (`domain/echo/linear.ts`): learns how the room turns the computer's track into what the mic hears, and subtracts it. A frequency-domain Kalman filter,
   which holds still by itself while the user talks over the echo. It goes over each minute twice, so the beginning is as clean as the end.
2. **DTLN-aec** (`adapters/echo/dtln.ts`, `dtln-aec-1` + `dtln-aec-2` in the model registry, 7 MB, MIT, on `onnxruntime-node`): what small loudspeakers distort is not linear and stays after step 1.
   On recordings from real devices the linear filter alone removed nothing that mattered in some of them. The net alone does worse than after the filter. The smallest size: the larger ones were not better and take far longer.
3. **Silence where only echo was** (`muteEchoOnly`, `echo.cutDb`): what is left of an echo is very quiet, but Silero still hears speech in it and whisper writes it down.

- The net answers 384 samples late (one window less one step); `clean` puts that back. Without it the mic is 24 ms off and comparing it with the original makes no sense.
- Speed on an M1: about a tenth of the length of the minutes that have echo.

## Shown to the user

- Progress: event `echo` (`total` 0 while looking, then minutes), step and line in `app/stage.ts`.
- `note.json` `layers.echo`: `removed`, `none`, or absent (not looked at, or it failed). "Summarize again" keeps it.
- At the end of the note: `removed` says so; `none` says nothing about headphones; absent keeps the old warning.

## Considered

- **Voice processing of the system** (macOS VoiceProcessingIO, `echoCancellation` of Chromium): fights the call app for the mic. See mandatory rule 1.
- **WebRTC AEC3**: made for a live call at 48 kHz; the WASM builds are not maintained. We have the whole recording and need no real time.
- **SpeexDSP** (BSD): a linear filter plus a suppressor from before neural nets; the linear part is what step 1 does.
- **LocalVQE** (Apache-2.0): not tried.

## Open

- Tried on made-up meetings and on public samples from real devices. **Not measured yet** on a whole meeting of our own through loudspeakers; `minPeak`, `aboveNoiseDb` and `cutDb` may move then.
- A delay that jumps within a minute (the aligner pads or drops) is followed only as far as the filter reaches (about 0.18 s later, not earlier).
- A Bluetooth speaker more than 0.5 s late is not found.
- Cleaning while recording (the live transcript): not planned.
