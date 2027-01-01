# Architecture

For people about to change the code: the processes, where data goes, which folder holds what, and where to edit to add
an engine / provider / processing step / IPC command / screen. The reasons for the big choices are in
[decisions/](decisions/); internal vocabulary (layer 1–4, near-live, track…) is explained in [glossary.md](glossary.md).

## Overview

```
┌────────────────── Electron main (src/electron/main.ts + main/, use cases: src/app/) ─────────────────┐
│ Store (AppState) ◀── app/: recording · live · queue · meeting-detect · ai-settings · folders         │
│     │ "state"                       │ spawn (Electron's Node)         │ spawn                        │
│     ▼                               ▼                                 ▼                              │
│ app window (renderer/app.ts + app/) CLI `live` (near-live worker)     CLI `run --session` (step 1)   │
│ hidden capture (renderer/capture)   └─ whisper-server / Soniox        └─ pipeline: ASR → … → .md     │
│ meeting detection popup             mic-watch helper (Swift, CoreAudio)                              │
└──────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

There are three groups of processes, one job each:

| Process | What it does | Code |
|---|---|---|
| **main** | Windows, tray, menus, system permissions, owns the recording files, processing queue, settings + keys | `src/electron/main.ts`, `src/electron/main/`, `src/app/` |
| **renderer** | UI (app window), audio capture (hidden capture window), popup | `src/electron/renderer/` |
| **child CLI** | Recognition, summary, near-live worker, audio export; runs in an Electron utility process | `src/cli/`, `src/pipeline*`, `src/pipeline/live/` |

Heavy work (models, network) always runs in a child process: a pipeline failure does not take the recorder down with it, and model RAM is
returned when the process exits. Local models are in turn child processes of the CLI (`whisper-server`, `llama-server` on
127.0.0.1, random port).

## Directory layout

```
src/
  core/        shared types, no dependencies: app.ts (product name), types, config, schema/ (zod), i18n/, pipeline-events,
               errors.ts (errors recognized with instanceof: DataFileError, HttpError, SlowLlmError, RamError, TermExistsError);
               interfaces + data: asr.ts (AsrEngine), llm.ts (LLMProvider), recorder.ts (recorder protocol, RecorderSource),
               live.ts (near-live worker events), cloud.ts (CloudClient: the optional account), custom.ts ("Custom": a service by its base URL), data.ts (session.json, note.json, voices, glossary, folders, summary templates)
  domain/      pure logic, no I/O: prompts/ (all text sent to the LLM, built-in summary templates), vad/ (chunker, speech regions),
               asr/ (hallucination, confidence), lang/ (layers 1/3/4, term suggestions while recording, context guessing), echo/ (delay, linear filter), speaker/ (clustering,
               voice library, vectors), output/ (notes, diff, action items, PDF page), summarize/ (summary, structured notes, template suggestion),
               live/ (chunk plan, valve), meeting-detect/ (detector, popup), recorder/ (aligner, level, parts), folders/, account/ (Pro feature states), sync/ (recovery code, meeting ↔ parts, merging meetings and the library)
  adapters/    interface implementations, with I/O; one subfolder per adapter: asr/ (whisper-local/, openai-compatible/,
               soniox/ (async + real-time protocol), hosted/ (our own, for Pro) + engine.ts), llm/ (anthropic/, openai/, llama-local/, claude-code/, cloud/ (our own, for Pro) + index.ts, apis.ts,
               sse.ts), custom-service.ts (what a "Custom" service offers), recorder/ (session, opus, join + desktop-capturer/ (Electron source, used only by electron/), mock/ (audio-mock),
               native-helper/ (JSON-lines)), audio/, vad/silero, echo/ (DTLN-aec, removing the speakers from the mic), speaker/ (CAM++, diarize, provisional names), models/ (registry, RAM gate,
               free-port), meeting-detect/ (helper), cloud/ (client of the project's server, sign-in listener, relay for our own models and what their errors mean, encryption of synced data), dataset/, storage/ (data file repos: SessionRepo, NoteRepo, VoiceRepo,
               GlossaryRepo + LexiconRepo, FolderRepo, TemplateRepo)
  pipeline/    runner.ts (stage order), stage.ts (RunContext, PipelineDeps), stages/, transcribe.ts (ASR loop, shared
               with near-live), summary-trace.ts, live/ (near-live worker; soniox-rt.ts coordinates Soniox real-time)
  app/         app use cases, no Electron: recording, queue (creating notes), live, live-transcript (read back after a stop), live-terms + live-context (suggestions while recording), line-ask (the LLM on one line of a summary),
               meeting-service + meetings (editing meetings), folders, templates, terms + term-queue, models (model downloads),
               model-picks (what is said about each model), model-prices (cost estimate), ai-settings + settings, meeting-detect, account (optional sign-in, profile sync, Pro features), cloud-llm (our own models: versions, relay), feedback (what the user writes to us), sync, sync-engine, sync-files, sync-library (sync between computers: keys; sending, receiving, merging; the files of a meeting; folders, terms, templates, contacts), profile, startup, store (AppState), prefs, stage (progress), cli-runner, onboarding
  electron/    main.ts (composition root) + main/ (windows, menus, tray icon outside macOS, presence: Dock + login item, pdf: page → PDF file, ipc-handlers: dialogs + calls into app/), ipc/, renderer/
  cli/
test/          same layers as src/: core/, domain/, adapters/, pipeline/, app/, electron/ (tests for that layer's modules),
               architecture/ (dependency rules between layers), fixtures/
```
Dependency rules: `core` imports nothing in `src/`; `domain` imports only `core` and does **no I/O** (fs, process, network: file
reads/writes live in `adapters/storage/`); `adapters` import `core` + `domain`; `pipeline` wires them together; `app` uses all of them and does not
import `electron`; `electron`/`cli` are outermost (`cli` does not import `electron/`). The only exception: `app` may import types from
`electron/ipc/views.ts` (the data the renderer receives; types only, imports nothing, because the renderer compiles only `src/electron`).
A lazy `import("…")` also counts as a dependency.
`test/architecture/layers.test.ts` enforces these rules, with no exception list.

## Recording

```
capture window: getUserMedia (mic) + getDisplayMedia loopback (system audio), AudioContext 16 kHz
   ──RecorderMessage over IPC (rec:msg)──▶ RecordingSession (main)
   ──▶ aligner (pad/drop by clock) ──▶ me.opus / them.opus, 1 Ogg page per second + fsync
```

- The recorder sits behind a JSON-lines protocol (`src/core/recorder.ts`): `pcm`, `level`, `warn`. The current source is the
  capture window; later it can be replaced by a native helper without changing the layers above ([ADR 0002](decisions/0002-capture-desktopcapturer.md)).
  `RecorderSource` also has `MockFileSource` (audio-mock): tests and CI play a file instead of a device.
- Gaps (at start, device change, crash) are written as silence: time in the file = meeting time. A break after a stop is left out of both.
- Crash: what was recorded stays intact (at most 1 second lost). After a crash or a stop, recording continues into `me.N.opus`, `join` stitches them.
- Each session is a folder in `recordings/` with `session.json` (`uid`, status, language, terms, folder, warnings, clock
  drift), `notes.md` (handwritten notes), `live.jsonl` (near-live transcript), logs.

Two rules that must not be broken: the mic is opened **without** voice processing (so it does not fight Teams/Zoom for the mic), and the app **plays no
sound at all** while recording (loopback captures the app's own sound too). Details in CLAUDE.md, "Mandatory technical rules".

## Near-live (during the meeting)

The `cli live` worker reads the opus file as it is being recorded (`adapters/audio/opus-tail.ts`), cuts chunks by VAD exactly as post-meeting processing does
(`domain/live/plan.ts`), recognizes them, writes `live.jsonl` and sends segments to the app over stdout. Safety valve (`domain/live/valve.ts`): latency
> 3 minutes and still rising → stop, unload whisper, retry after 10 minutes. With the Soniox engine this is replaced by a real-time stream over
WebSocket: the protocol is in `adapters/asr/soniox/realtime.ts`, the coordination (file reading, VAD, `live.jsonl`) in `pipeline/live/soniox-rt.ts`.
After the meeting, the pipeline keeps the near-live part already done and only recognizes what is missing.

## Step 1: pipeline (after the meeting)

`src/pipeline/runner.ts` holds only the **order**; each step is in `src/pipeline/`, all reading/writing one `RunContext`:

```
prompt (layer 1) → [ASR phase: decode → VAD → chunk → ASR, engine stopped in finally]
→ speakers (CAM++) → stash word timestamps → layer 3 (lexicon)
→ [LLM phase: load → layer 4 → summary (by template) → term suggestions, model unloaded in finally]
→ per-word timestamps → keep tick marks → note versions → .md + .note.json + .run.json
```

Each model lives only inside its "phase" function, and the LLM phase starts only after the ASR phase returns: whisper (~3.9 GB) and the local LLM
are never in RAM at the same time ([ADR 0006](decisions/0006-ram-sequential.md)). On top of that, `adapters/models/ram.ts` holds a machine-wide
lock and compares the requirement with free RAM before loading any model.

Progress for the app is sent as messages between the processes (`src/core/pipeline-events.ts`), separate from the text log (the log keeps its exact text because
the benchmark repo reads it).

### The four language layers

| Layer | Where | What it does |
|---|---|---|
| 1 | `domain/lang/glossary.ts`, `pipeline/stages/prompt.ts` | A natural Vietnamese sentence containing the meeting's terms → whisper's `initial_prompt` (~224 tokens) |
| 2 | `adapters/asr/`, `domain/asr/` | whisper large-v3, forced language (`vi` by default, or `en`), 25–30 s chunks cut by VAD |
| 3 | `domain/lang/lexicon.ts` | Transcription table → term ("cam pên" → "campaign"), deterministic, only the meeting's terms |
| 4 | `domain/lang/refine.ts` | LLM fixes the remaining terms; no paraphrasing/deleting, keeps length, timestamps, numbers, dates, negation and diacritics (`meaning-guard.ts`) |

A meeting's terms are in `session.json.terms` (a private copy, the glossary is not looked up again on each run).

### LLM prompts and summary templates

All text sent to the LLM (layer 4, summary, term suggestions, context guessing) is in `src/domain/prompts/` (see the README there).
The summary returns JSON by schema; the markdown is generated by code (`domain/summarize/note.ts`). Summary templates by meeting type: built-in templates in
`domain/prompts/templates.ts`, custom templates in `templates.json` (`adapters/storage/templates.ts`), template suggestion in
`domain/summarize/template-suggest.ts`, those that fit a finished meeting in `domain/summarize/template-match.ts`. Details: [design/summary-templates.md](design/summary-templates.md).

## Notes (output)

One meeting = one `.md` (for people) + `.note.json` (for the app, which does not parse markdown). `note.json` keeps **every version**:
each "Summarize again" with a different model is a new version (summary + transcript), the same model replaces it unless the user edited it. The top-level fields are a copy
of the version being viewed (`domain/output/markdown.ts`).

## Data on disk

Root: `~/Library/Application Support/gomnote/` (change with `GOMNOTE_HOME_DIR`), run from source or installed. Nothing the user makes
or downloads lives next to the code. Single folders can be moved: `GOMNOTE_OUTPUT_DIR` (notes), `GOMNOTE_MODELS_DIR`, `GOMNOTE_RECORDINGS_DIR`.

| File | Contents | Read through |
|---|---|---|
| `config.json` | Settings (engine, provider, model, paths…) | `core/schema/config.ts` (zod, every field) |
| `secrets.json` | API keys, session, sync keys, encrypted with Keychain (safeStorage), 0600 | `app/settings.ts` `KeyStore` |
| `recordings/<id>/session.json` | One recording session | `core/schema/session.ts` (loose, with `version` + migration) |
| `notes/<id>.md`, `.note.json` | Notes (markdown; structured version for the app) | `core/schema/note.ts` (loose, with `version` + migration) |
| `models/` | Downloaded models (whisper ggml, ONNX, GGUF) | `adapters/models/registry.ts` (SHA-256 checked on download) |
| `data/glossary.json`, `lexicon.json` | Terms, transcription variants (hand-editable) | `core/schema/glossary.ts` (loose: keeps comments like `_comment`) |
| `data/voices.json` | Named voice features (biometric data, no audio) | `core/schema/voices.ts` |
| `folders.json` | Folders | `core/schema/folders.ts` |
| `templates.json` | User-created summary templates | `core/schema/templates.ts` |
| `app-state.json` | Window size, onboarding | `app/prefs.ts` (broken = defaults) |

Data file reads/writes live in `src/adapters/storage/`, one repo per kind (`SessionRepo`, `NoteRepo`, `VoiceRepo`,
`GlossaryRepo` + `LexiconRepo`, `FolderRepo`, `TemplateRepo`); data
types are in `src/core/data.ts`. A broken file = `DataFileError` naming the field. A file the app writes back (folders, voices) but cannot read is never
overwritten by the app: editing folders / naming voices reports an error instead of saving. Changing the structure of a file that has `version` means bumping the version and adding a migration with a test.

## Electron main and the app layer

`main.ts` is the composition root: it reads env and test mode, builds the controllers from `src/app/`, and connects them to Electron (windows,
tray, menus, dialogs, the audio playback protocol). `src/app/` holds the app's use cases: it **does not import `electron`** and receives dependencies through
constructors, so tests need no Electron (`test/app/app-controllers.test.ts`, `test/app/meeting-service.test.ts`).

- `store.ts`: the single `AppState`; controllers change it and call `changed()`, windows and tray update themselves.
- `recording.ts` / `live.ts` / `queue.ts` / `cli-runner.ts`: recording, the near-live worker, the note creation queue (one session at a time), running child CLIs.
- `meetings.ts` + `meeting-service.ts`: reading/editing meetings; rules by app state (no edits while recording or processing,
  "Summarize again" goes into the queue, deleting a folder moves its meetings to "Unfiled", audio export, voices).
- `meeting-detect.ts`: meeting detection (call app holding the mic, browser tab URL) + the asking popup. Only asks, never records on its own.
- `ai-settings.ts` + `settings.ts`: provider/model/engine, keys in Keychain. Keys reach the CLI **only** through the child process's environment variables.
- `startup.ts`: at app launch (starter glossary, migrations, unfinished sessions).
- `terms.ts` + `term-queue.ts`: the "Terms" section (A→Z term library, review queue, ignore list). Nothing enters the library unless the user clicks "Add".
- `live-terms.ts`: term suggestions for the meeting being recorded (from the live transcript + notes, logic in `domain/lang/live-terms.ts`); "Use" adds only to that meeting.
- `live-context.ts`: guesses the meeting context after a few minutes of recording (one LLM pass, logic in `domain/lang/meeting-context.ts`) for whisper's prompt sentence.
- `templates.ts`: summary templates (custom, folder defaults, suggestion by recurring schedule).
- `models.ts`: downloading missing models (order, progress, retry); which models are needed is asked from the engine/provider.
- `stage.ts`: pipeline progress events → status line and step list in the app.
- `electron/main/ipc-handlers.ts`: every IPC command, thin: dialogs, Finder/Trash, then calls into `app/`.

### IPC

One contract for all three sides (`src/electron/ipc/`): `contract.ts` (command names, channels, parameter/result types, events),
`args.ts` (zod, runtime parameter checks), `views.ts` (types of data the renderer receives). The sandboxed preload cannot import, so it asks
main for the channel table at startup. Each command checks the calling window (app / capture / popup) before running.

## Renderer

The app window is ES modules with no bundler: `renderer/app.ts` (entry) + `renderer/app/` (one module per view, shared state
is one object `S` in `state.ts`). Markup is built with the `` html`…` `` tag (`renderer/app/html.ts`): every interpolated value is
escaped, except markup already built with `html`; it reaches the page only via `setHtml`/`replaceHtml`. CSP blocks inline scripts and styles. UI text is written in English and goes through `tr("…")`; the Vietnamese
translations are in `src/core/i18n/vi.json` (a test reports missing ones).

## Adding…

| Add | Edit |
|---|---|
| ASR engine | An `AsrEngine` adapter in its own folder `src/adapters/asr/<id>/` + the id in `ASR_ENGINES` + an `ASR_ENGINE_DEFS` entry (`adapters/asr/engine.ts`: description, local models to download, real-time or not). An engine that streams while recording: add a runner to `REALTIME` (`pipeline/live/worker.ts`). Outside `src/adapters/asr/` nothing compares engine ids (except the renderer's engine picker). |
| LLM provider (API) | An `LLMProvider` adapter in its own folder `src/adapters/llm/<name>/` + an entry in `API_PROVIDERS` (`adapters/llm/apis.ts`) + factory and `listApiModels` in `adapters/llm/index.ts` |
| Post-meeting processing step | A `Stage` function (or `LlmStage` if it needs a model) in `src/pipeline/` + one line in the list in `src/pipeline/runner.ts` |
| Progress shown in the app | An event type in `pipeline-events.ts` + a label in `app/stage.ts` |
| IPC command | `IpcMethods` + `IPC_CHANNELS` (`ipc/contract.ts`) + `IPC_ARGS` (`ipc/args.ts`) + `handle(...)` in `main/ipc-handlers.ts` |
| Something the user does in the app | A method in `src/app/` (rules + I/O through `adapters/storage/`; no `electron` import, with tests) + a thin handler in `electron/main/ipc-handlers.ts` |
| New data file | Type in `core/data.ts` + zod schema in `core/schema/` + a repo class in `adapters/storage/` |
| Error that must be recognized elsewhere | A class in `core/errors.ts`, compared with `instanceof` (error text is translated, never compare text) |
| Recording source (native helper) | Implement `RecorderSource` (`core/recorder.ts`) in `src/adapters/recorder/<name>/`; an out-of-process helper speaks JSON-lines via `native-helper/jsonl.ts` |
| Screen / view | A module in `renderer/app/`; DOM listeners in the module's `install…()` function, called from `app.ts` |
| Field in config.json | `Config` + `defaultConfig()` (`src/core/config.ts`) + `ConfigSchema` (`core/schema/config.ts`); a mismatch is a compile error |
| Dependency | Only whitelisted licenses; `npm run licenses` must pass (blocks GPL/LGPL/AGPL and "MIT + Commons Clause" too) |

Detailed design by area (how it runs, why): [design/](README.md#design-by-area).
