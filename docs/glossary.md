# Internal vocabulary

Words used in the code, CLAUDE.md and issues, with where they live in the code.

| Term | Meaning | Code |
|---|---|---|
| **Layers 1–4** | The four language processing layers: (1) prompt hinting terms to whisper, (2) whisper, (3) transcription fix table, (4) LLM refine. See [ADR 0007](decisions/0007-language-layers.md) | `src/domain/lang/`, `src/pipeline/` |
| **Step 1 / step 2** | Step 1 = the pipeline that turns a recording into notes. Step 2 = the recorder that records two tracks | `src/pipeline/runner.ts`, `src/adapters/recorder/` |
| **Track** `me` / `them` / `mixed` | `me` = the user's mic ("Me"); `them` = system audio ("Them"); `mixed` = an existing pre-mixed file (import) | `core/recorder.ts` |
| **Session** | One recording: a folder in `recordings/` with `session.json`, the opus files, logs | `adapters/recorder/session.ts`, `core/schema/session.ts` |
| **Part** | One continuous stretch of a session. A crash followed by more recording creates `me.1.opus`, `me.2.opus`…; `join` stitches them | `adapters/recorder/join.ts` |
| **Chunk** | A 25–30 s piece of audio cut at VAD boundaries, the unit sent to ASR | `domain/vad/chunker.ts` |
| **Segment** | A transcript sentence/passage with timestamp, speaker, per-word timestamps (`wt`), doubtful words (`doubt`) | `domain/asr/`, `domain/output/markdown.ts` |
| **Near-live** | Transcript during the meeting, 40–60 s behind, chunks identical to post-meeting processing. See [ADR 0005](decisions/0005-near-live.md) | `src/pipeline/live/` |
| **Real-time** | Soniox only: WebSocket stream, with **partial text** | `adapters/asr/soniox/realtime.ts`, `pipeline/live/soniox-rt.ts` |
| **Valve** | Self-downgrade mechanism: near-live too far behind → stop; local LLM generating too slowly → stop early | `domain/live/valve.ts`, `adapters/llm/llama-local/rate.ts` |
| **Hallucination** | Whisper making up text (endless repetition, "Hãy subscribe cho kênh…") on silence or with the wrong language; filtered out, the chunk is rerun | `domain/asr/hallucination.ts` |
| **Glossary** | The user's term file (`data/glossary.json`): terms, priority. The app shows it flat A→Z | `domain/lang/glossary.ts` |
| **Tag** (topic) | A group in the glossary file (`core` = "General"). Only the CLI uses it (`--topic`); the app has no groups | `domain/lang/glossary.ts` |
| **Terms** (meeting terms) | The term list copied into `session.json.terms`; a new meeting starts empty, the app adds terms while recording | `core/schema/session.ts` |
| **Lexicon** | Table of phonetic variants → term ("cam pên" → "campaign"), used in layer 3 | `domain/lang/lexicon.ts`, `data/lexicon/*.json` |
| **Notes** (note) | The output of step 1: `<id>.md` + `<id>.note.json` | `domain/output/markdown.ts` |
| **Version** | Each "Summarize again" with a model is one version in `note.json.summaries[]` | `domain/output/markdown.ts` |
| **My notes** | The box the user types into during the meeting (`notes.md`), fed into the summary | `app/meetings.ts` |
| **Action items** | Checklist items in the summary; ticked in the app | `domain/output/todos.ts` |
| **Voice** | Named voice features (CAM++ embedding), in `voices.json` | `src/{domain,adapters}/speaker/` |
| **"Người mới N"** ("Speaker N" in English notes) | Fixed label for an unnamed voice cluster | `adapters/speaker/diarize.ts`, `labelsIn` in `domain/prompts/language.ts` |
| **Provisional name / hint** | Speaker name guessed during the meeting (from saved voices), display only, never written to disk | `adapters/speaker/live.ts` |
| **RAM gate** | Machine-wide model lock + comparing need against free RAM before loading a model. See [ADR 0006](decisions/0006-ram-sequential.md) | `adapters/models/ram.ts` |
| **Phase** | The part of the pipeline a model lives in (ASR phase, LLM phase) | `pipeline/stages/asr.ts`, `pipeline/stages/llm.ts` |
| **Stage** | One step of the pipeline, reads/writes `RunContext` | `src/pipeline/` |
| **Engine** / **provider** | Engine = ASR (whisper-local, openai-compatible, soniox); provider = LLM (anthropic, openai, local) | `adapters/asr/engine.ts`, `adapters/llm/` |
| **audio-mock** | Fake recording source that plays a file instead of a device, for tests and trying the app | `adapters/recorder/mock/mock-source.ts` |
| **Dataset** | Audio + per-layer transcripts saved on the machine to measure quality; never uploaded | `src/adapters/dataset/` |
| **Lab** | Separate (private) benchmark repo, calls the CLI as a black box. See [ADR 0013](decisions/0013-benchmark-in-lab.md) | — |
| **Test mode** (isolated) | Running the app with `GOMNOTE_SCREENSHOT` / `GOMNOTE_SELFTEST` / `GOMNOTE_AUDIO_MOCK`: doesn't touch real data | `electron/main.ts` |
