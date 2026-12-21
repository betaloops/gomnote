# Near-live and real-time

Transcript during the meeting: whisper near-live (latency valve), Soniox real-time.

Design notes: how this part works, why, and the measurements so far.
"Not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Near-live worker

- `src/pipeline/live/` + `src/domain/live/` near-live: `plan.ts` (which chunks are final, pure), `valve.ts` (latency valve, pure), `worker.ts`
  (tail opus → `SileroStream` → `planLive` → `transcribeChunk`), `store.ts` (`live.jsonl`). `adapters/audio/opus-tail.ts` reads an
  opus file that is still being written (complete pages only). `pipeline/transcribe.ts`: `transcribeChunk` shared by batch/live; `subtractCovered`.
- Prompt per chunk from `LiveTerms` (re-reads `session.json.terms` every 2 s); `live.jsonl` writes a `prompt` line when it changes.
  Term suggestions while recording (added to `terms` when the user clicks "Use"): [terms.md](terms.md), "Term suggestions during recording".

Near-live chunks recognized before the meeting context exists are recognized again after the meeting with the context sentence
(`beforeContext`, see [language-layers.md](language-layers.md) "Re-recognizing the part before the context"). The context is 1–3 options
the LLM produces from ~4 minutes on (again up to minute 15 until the user picks); the highest-scored one is used right away. If the user picks another one (`chooseAbout`), chunks recognized with the
old sentence are also recognized again ("Context: scored options" in the same file).

## Redemption 600ms

**Redemption 600ms** (`vad.redemptionMs`): once VAD drops below the threshold it must stay there for 600ms
before the speech region closes. Hesitations mid-sentence don't become chunk cut points. Near-live closes chunks by exactly this rule.

## Latency safety valve

**Near-live has a safety valve based on latency, not RTF.** The worker (`cli live`, started by the app when recording) reads
`me.opus`/`them.opus` incrementally and chunks with `planLive`. Tests prove the result is identical to batch chunking: every chunk except the last
is final; the last chunk is sent when it reaches 25 s or the track has been silent for 8 s. Latency = time the transcript is done − time the last audio of the chunk was
captured (`part start + chunk end`, since `ms` is anchored to the real clock). One extra sample every 30 s while a chunk is pending, so a hung whisper
is caught too.
- Degrade when **2 consecutive samples are both > 3 minutes and the second is larger than the first**. Then stop transcribing during the
  meeting, unload whisper, and leave the skipped part for after the meeting.
- Visual notice: a banner in the window, no sound.
- After **10 minutes without incident**, retry near-live from the current point. A model load refused while degraded
  counts as an incident and restarts the 10 minutes.
- Layer 3 (lexicon) is applied to segments sent to the app, **not** to `live.jsonl`: the file keeps whisper's raw output,
  and the post-meeting pipeline runs layer 3 itself as it would without near-live. Layer 4 does not run live (RAM).
- Results are written to `live.jsonl`. After stopping, the pipeline keeps the live segments and only recognizes speech outside the
  ranges already covered. Pieces < 1 s are dropped. Whisper loads only when chunks actually remain.
- Exception: a **weak chunk** (≥ 4 s of VAD speech but the kept segments cover < 25%) does not count as covered → recognized
  again as a batch chunk (`weakChunk`, pipeline/live/store.ts). Live segments are hallucination-filtered again on read, so
  phrases newly added to the list apply to already-recorded sessions too. Each chunk line records `speechSec`, `retry`, `empty`
  (`no-output`/`filtered`), `dropped` to show why a chunk produced few words. Seen: a 29 s chunk came out empty, the batch version had ~95 words.
- The processing queue does not run while recording: whisper belongs to the worker then.
- Measured with the app + 150 s mock on M1: latency 7–29 s, post-processing 7.7 s instead of re-recognizing everything.

## Soniox real-time

- Soniox real-time (on when `asr.engine: soniox` and `asr.soniox.realtime`, default true).
  The protocol (socket, config frame, `RtTranscript`) is in `src/adapters/asr/soniox/realtime.ts`; orchestration for one recording (tail file,
  VAD gate, reconnect, `live.jsonl`) is in `src/pipeline/live/soniox-rt.ts`, selected via `REALTIME` in `pipeline/live/worker.ts`
  (adapters don't import pipeline). In this mode the live worker doesn't chunk: tail opus (1 page/s) → s16le → 1 WebSocket per track
  (`stt-rt-v6`, auth via the `Authorization` header, Node 24's built-in WebSocket in Electron, no added dependency),
  `enable_endpoint_detection`. Final tokens → a segment at sentence end / `<end>` / after 15 s without punctuation (`RtTranscript`, pure,
  tested); written to `live.jsonl` as `chunk` lines with [start,end] = the part Soniox has finalized → the post-meeting pipeline **keeps the real-time version**
  and only recognizes (async) the uncovered part. Non-final tokens + unclosed finals = **partial text** (event `partial`, the app shows it faded/italic,
  not written to disk). Layer 3 is applied to text sent to the app, not to `live.jsonl`.
  Soniox real-time throughput **fluctuates** (measured on the same 20 s of audio: 0.4× to 1.2× real time; upload to
  Soniox 770 KB/s so it's not the network; at times the server stalls and then returns `408 request_timeout`). Valve: a track whose lag (sent −
  processed) > `rtMaxLagSec` (30 s) reconnects from the current point, the missed part is left for after the meeting. Connection lost → backoff 2–60 s, state
  `degraded` + banner. Reconnects only when there is audio (a socket that receives no audio is closed with "No audio received").
  The valve has 3 guards (`rtGuard`): reconnect only once the stream has been open ≥ `rtMaxLagSec`; a single file read yielding > max(`rtMaxLagSec`, 10 s)
  of audio is a **backlog** (the recorder backfilling silence in one go, a late-starting worker) → not sent, stream closed, left for after the meeting;
  a new stream opens only once the dropped stream has closed (at most 3 s). Seen: on stop, the recorder backfilled a whole 66' meeting at once, the file grew
  ~100 s per read, each read counted as "Soniox lagging" and reconnected right away while the old stream was still open → 38 times in 15 s, Soniox returned 429
  `limit_exceeded` (concurrent stream limit), and the app waited for the worker on stop.
  Measured on a 120 s clip played in real time: p50 3 s when Soniox is normal, p95 35 s when Soniox is slow. Cost: Soniox bills by **time the
  stream is open** (including when only keepalives are sent), $0.12/hour real-time vs $0.10/hour async. The "Them" track streams for the whole meeting.

  The "Me" track goes through Silero VAD in the worker (`SpeechGate`): the stream closes after
  `rtIdleCloseMeSec` (30 s) of silence, a new stream opens when there is speech, sending 3 s of audio before the point VAD fires (VAD fires ~2 s late:
  1 s opus page + confirmation time; a 1 s preroll lost sentence-initial words "Nên", "Ok." in the test). The first word after
  a long silence shows up 2–5 s later (connection setup). Timestamps are correct because each stream remembers its start second (`RtTranscript.baseSec`).
  Connection errors while "Me" is silent show no banner; the next speech retries on its own. `live.log`: each closed "Me" stream writes 1 line `stream #N ended: open Xs, K segment(s)`
  (K = 0 → "no text": VAD opened on noise, cost money with no text); on stop it writes a `summary` (stream count, empty stream count,
  % of time open vs recording time) to measure whether the VAD threshold for "Me" needs raising. On stop: send the remainder + an empty text frame, wait for `finished` up to 8 s.
