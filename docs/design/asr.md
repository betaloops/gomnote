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
