# Speech recognition (ASR)

ASR engines, per-word confidence, Soniox (cloud). Soniox real-time: [near-live.md](near-live.md).

Design notes: how this area works, why, and the measurements we have.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Engines

- `src/adapters/asr/` interface `AsrEngine` + adapters `whisper-local` / `openai-compatible` / `soniox` / `hosted` (Gomnote AI, for Pro: [cloud-llm.md](cloud-llm.md)); `src/domain/asr/` hallucination filter, confidence; the ASR loop is in `src/pipeline/transcribe.ts`.
  The rest of the code knows an engine only through `ASR_ENGINE_DEFS` (adapters/asr/engine.ts): name/cloud (`describe`), whether layer 1 reaches
  the engine (`promptUse`), its own log line, the real-time runner while recording (`realtime`). Do **not** write `asr.engine === "<id>"` outside `src/adapters/asr/`
  (the app's Settings are the exception: which engine to offer the user is a product question). Adding an engine = adapter + id in `ASR_ENGINES`
  + 1 entry in the table; the `Config` type and schema follow automatically.

## Custom: a service by its base URL

"Custom" in Settings → AI models → Speech model is `asr.engine: "openai-compatible"`: any service with OpenAI's `/audio/transcriptions` (OpenRouter, Groq, a Whisper server on this computer).
What it has in common with Custom for text (address, key, sharing one service for both, https): [llm.md](llm.md#custom-a-service-by-its-base-url).

- Config: `asr.cloud` (`baseUrl`, `model`, `models` = the names used so far). Near-live, one request per VAD chunk, layer 1 as `prompt`, the meeting's language forced.
- **The key** is in `secrets.json` (`customSpeechApiKey`) and reaches the CLI as `GOMNOTE_CUSTOM_SPEECH_API_KEY`. A config written by hand can name another variable (`asr.cloud.apiKeyEnv`); a key
  typed in the app replaces it.
- **Timestamps.** `verbose_json` with segments is asked for. A model that turns it down (HTTP 400/422) is asked for `json`, and its chunk becomes one segment of up to 30 s: times are coarse, and a chunk
  with several people gets one speaker. The card says so. OpenRouter: 30 of its 40 speech models list `verbose_json` (December 2026); only those are suggested, the others can be typed.
- **Segments without a leading space** get one: `joinSplitWords` takes a missing space for a word cut in two and would glue "của" and "tôi" together.
- **Names to suggest**: `GET /audio/transcriptions/models` (OpenRouter, whose `/models` has no speech models), else those of `/models` that sound like speech recognition (`src/adapters/custom-service.ts`).
- **A new model is tried** with a two-second tone made by the app, never with a recording: it proves address, key, model and language, not quality.
- 429, 5xx and no connection are tried again, 4 requests at most (2, 4, 8 s, or `Retry-After` up to 20 s).
- **On this computer** the app calls it "on-device". Its memory is not ours to check: no RAM gate, and it is not unloaded before the local LLM.
- **No word times** (`AsrEngine.wordTimes` absent), so a segment across a collapsed silence cannot be split. After the meeting, speech more than 8 s apart (as near-live's `flushSilenceSec`)
  is therefore never put in one chunk (`maxJoinGapSec`, chunker). Seen without that limit: the leftovers of near-live shared a chunk, and a sentence said at 33:08 was put at 06:56.
- **Not done:** word timestamps (they come outside the segments), so no split at long silences, no doubtful words, and the player marks sentences, not words.
- **Not measured yet:** WER of any of these models. **Not run yet** against a real service with a key.

## Too few words

Whisper sometimes shortens speech or skips most of it, with no known phrase to give it away and a segment that covers the whole chunk. Seen on a 34-minute meeting (large-v3 through OpenRouter):
29 s of speech came back as one sentence of five words, and the next 45 s as two sentences. Whisper on the computer had nearly all of it.

- `tooFewWords` (`src/pipeline/transcribe.ts`): ≥ 8 s of VAD speech with < 1.8 words per second → the chunk is sent once more, without prompt at T=0.4, near-live and batch alike. Not for a `deterministic` engine.
  `live.jsonl` has `retry: "sparse"`, the batch log a line "sent twice: sparse".
- The retry wins only with ≥ 1.5× the words and no loop.
- **Measured** on the near-live chunks of our own recordings with ≥ 8 s of speech: large-v3 on the computer, 1837 chunks, median 3.2 words/s, 73 (4%) below 1.8, 12 of them empty. OpenRouter, 67 chunks, 6 below.
  Soniox, 155 chunks, 1 below.
- **Measured** on 6 such chunks, retried on the computer at T=0.4: without prompt 13 → 26, 33 → 54, 16 → 76 and 32 → 58 words; one had 33 → 47, more words but worse ones (hence 1.5×); one empty chunk came back
  as a loop. With the prompt, four of the six stayed (nearly) as short. No reference transcript, judged by eye.
- **Not measured yet:** WER, and the retry against OpenRouter itself.

## Doubtful words by confidence

- `src/domain/asr/confidence.ts` doubtful words by ASR confidence (step 1 of "doubtful word review",
  no LLM yet). whisper `probability` / Soniox `confidence` per token → word (min over its pieces, punctuation pieces skipped) →
  `Segment.doubt` = `{w, p}` for words with p < 0.8, stored **by text, not by position** so it survives layer 3: a word that layer 3 replaces
  is no longer found, and its underline disappears on its own. The app puts a dotted underline under words with p < `DOUBT_SHOW` (0.5, `renderer/app.ts`), tooltip shows %.
  Stored up to 0.8 so several thresholds (0.3–0.8) can be compared on one run, aligned with a reference transcript (gomnote-lab). The 17-minute sample file, whisper large-v3: 2773 words, < 0.5 = 210 words (7.6%); by eye it catches many
  mishearings ("tùa", "lút", "nổi tích") but also underlines many sentence-initial filler words ("Dạ", "Thì", "hả", "nè"). No reference yet,
  so no precision number yet. Soniox not tried yet with real audio.

## Soniox (async)

- `src/adapters/asr/soniox/soniox.ts` Soniox cloud ASR (the 3rd adapter of `AsrEngine`; whisper
  stays the default). Per VAD chunk: upload file → create transcription (`stt-async-v6`) → poll → fetch tokens → **delete both the file and
  the transcription** (Soniox keeps them 30 days by default). No forced language: `language_hints: ["vi","en"]` (`["en"]` for an English meeting; the forced-language rule
  is for the whisper decoder, pitfall #3). Layer 1 is **not sent** by default (`asr.soniox.useGlossary: false`):
  on the 17-minute sample file, every place the glossary changed was wrong ("logo SkyTalk" → "TikTok", "duyệt của sếp" → "ad set",
  an abbreviation → "SEO") and it caught no extra terms; without the glossary Soniox hears "SkyTalk" correctly on its own. When enabled, all
  of the meeting's terms go into `context.terms` (~10k characters) + the prompt sentence into `context.text`. Not measured yet on a term-dense meeting.
  `asr.soniox.general` (`[{key, value}]` → `context.general`) and `asr.soniox.terms` (a fixed list, placed before the
  tag-based terms in `context.terms`) are sent **regardless of** `useGlossary`, for both async and real-time (`sonioxContext`). Empty by default,
  no place to edit them in the app: meant for gomnote-lab A/B (recipes `sonioxGeneral` / `sonioxTerms`). **Not measured yet.** Layer 3 still runs. Token → word (a token with a leading space = new word) → `words` with timestamps,
  so `splitAtGaps` and splitting by speaker work as with whisper + DTW; segment = sentence, or at a pause ≥ 1.5 s. `deterministic`: no
  retry for pitfalls #3/#4 (resending only costs money for the same result). 429/5xx/network errors are retried 3 times. No model to load, so it skips the RAM gate;
  near-live uses it directly. Soniox diarization is **off** (speaker labels are not consistent across 30 s chunks; CAM++ keeps that job).
  Chosen in the app (Settings → AI models) → `asr.engine` in `config.json`; the Soniox key is encrypted with the Keychain in
  `secrets.json` (field `sonioxApiKey`), reaches the CLI/worker through env `SONIOX_API_KEY` (`asr.soniox.apiKeyEnv`). "Check" calls
  `GET /v1/models` (no audio sent), and reports if the model is missing or does not support the meeting language. WER/latency vs. whisper not measured yet
  (measured in gomnote-lab: recipe `engine: soniox`).

## Lighter local engines: large-v3-turbo and tinyasr

Measured in gomnote-lab (#13, #14) on an M1 Pro: 2 meetings, 1,544 reference words, 120 of them English words said inside Vietnamese. Layer 3 on, layer 4
off, 1 run each. "Term list" = the layer 1 list the app builds without a meeting context; tinyasr gets the same terms as context phrases.

| Engine | Layer 1 | English words right | WER | Words lost | ASR time |
|---|---|---|---|---|---|
| large-v3 | term list | 75% | 20.7% | 64 | 197 s |
| large-v3 | context sentence | 69% | 24.1% | 81 | 190 s |
| large-v3 | none | 65% | 25.8% | 91 | 159 s |
| large-v3-turbo | term list | 75% | 23.1% | 47 | 76 s |
| large-v3-turbo | context sentence | 59% | 27.3% | 78 | 70 s |
| large-v3-turbo | none | 67% | 23.2% | 72 | 72 s |
| tinyasr (`vi`, commit c2e03f2) | term list | 57% | 22.6% | 53 | 27 s |
| tinyasr | none | 51% | 22.4% | 52 | 26 s |

- **Turbo is the light choice**: with the term list it hears English as well as large-v3, about 2.6× faster. With a context sentence it does clearly worse.
- **[tinyasr](https://github.com/dkaraush/tinyasr) is not integrated** (Zipformer, ~35 MB per language, Apache-2.0, ~280 MB of RAM). It is the fastest and loses few words, but spells
  English the Vietnamese way (phone → "phôn", job → "chóp"). Given only the English words really said, it gets 79% right: it needs to know the words
  beforehand. It gives no confidence per word (no doubtful words) and takes one language per recognition.
- Its WER is about 1 point too high here: the references write numbers in digits, tinyasr often in words. Its Vietnamese is on par with large-v3.
- Limits: 2 meetings, references corrected from a large-v3 draft (may favour whisper). The context sentence losing to the term list contradicts earlier
  measurements ([language-layers.md](language-layers.md)); not explained yet.
- **Not measured yet**: Windows, Intel/AMD, a computer without a GPU, RAM of turbo.
- Measure again when tinyasr has a new `vi` model or better context phrases, or when turbo is too slow on a real user's computer. How: `tools/tinyasr-server/` in the lab.
