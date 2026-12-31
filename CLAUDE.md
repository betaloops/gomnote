# CLAUDE.md

The project's original brief (from "Context" to "Known pitfalls"), plus development notes at the end. Design details per area: `docs/design/`.
The decisions in the "settled" table are **not to be proposed again**.

## Context

Project name: **Gomnote** — singular, no "s". Repo, package name and root folder: `gomnote`.
Official name and brand, in the UI, README and docs: "Gomnote", only the G is a capital. No diacritics ("Gómnote") anywhere
in code, domain or file names. If the notes folder is moved, its path is re-pointed at startup:
[docs/design/data-files.md](docs/design/data-files.md).

Tagline in README.en.md (all in English): "Gomnote — turns meetings into notes, even when you mix English into your Vietnamese".
Vietnamese tagline (README.md, the default README, and `APP.tagline`): "Gomnote — gom cuộc họp thành ghi chú, hiểu cả khi bạn nói tiếng Việt xen tiếng Anh".
**Gomnote is the official name.**
Domain: **gomnote.app**; project email: `hello@gomnote.app` (also the commit email in this repo).
Still, **don't bake the name into many places**: declare it once in code and reference it from there; don't scatter the string "Gomnote" across the code.
→ The single place: [src/core/app.ts](src/core/app.ts) (`APP.name`, `APP.id`, `APP.envPrefix`, `APP.domain`).
The dev bundle id is `local.gomnote` (`scripts/make-bundle.sh`); the release build uses `app.gomnote` (after the domain, `scripts/release.sh`).
Never change the release one after the first release: macOS ties the Microphone/System audio recording/Automation permissions to the bundle id; changing it means asking for the permissions again.

Desktop app that records meetings (MS Teams, Google Meet, Zoom), transcribes, then summarizes. The only difference from Granola/Otter/Fireflies: **handles Vietnamese mixed with English well**, because Vietnamese people in meetings often speak Vietnamese with English words inserted ("deadline này gấp quá, mình review lại KPI rồi follow up với khách nhé").

Users: individuals, teams and businesses in Vietnam, **not any particular industry or department**; later expanding beyond Vietnam.
Don't tie the product, docs, examples, prompts or default data to one industry. Anything industry-specific is an add-on, not a default:
terms the user adds to the library, an industry set of transcription variants is a file in `data/lexicon/`, the domain enters the prompt
via the user profile (`profile.about`) and the meeting context.

The dev is the project owner. Open source project (MIT), a Pro version may be sold later. Copyright holder: betaloop.

**Dev machine: MacBook Apple Silicon M1, 16GB RAM.** Write platform-specific code for the platform at hand, don't abstract early for others.
In docs, don't present Gomnote as tied to one OS: say "your computer", "on-device", not "your Mac" / "macOS only".

## Settled decisions — do not propose again

Reasons and consequences are in the ADR in the last column. Changing a decision (project owner only): edit the ADR, then edit the row here.

| Area | Decision | ADR |
|---|---|---|
| Framework | Electron + TypeScript | [0001](docs/decisions/0001-electron-typescript.md) |
| Capture | `desktopCapturer` with `audio: 'loopback'`, no native module in v1. Echo of the speakers: removed after the meeting (linear filter + DTLN-aec), the recording stays as it was | [0002](docs/decisions/0002-capture-desktopcapturer.md) |
| ASR | whisper.cpp + Metal, `large-v3`; Silero VAD; 25–30s chunks cut by VAD, force-cut with overlap if too long | [0003](docs/decisions/0003-asr-whisper-local.md) |
| ASR language | Forced per meeting: `vi` (default, English mixed in) or `en`, chosen in Settings → AI models. No auto-detect, no language lock | [0004](docs/decisions/0004-language-vi-hard.md) |
| Mode | **Near-live** (40–60s delay), not true live. The only exception: `asr.engine: soniox` → real-time, with partial text | [0005](docs/decisions/0005-near-live.md) |
| RAM | whisper and the local LLM **sequential, never in RAM together**: unload whisper (`finally` in `pipeline/runner.ts`) before loading the LLM | [0006](docs/decisions/0006-ram-sequential.md) |
| LLM | Behind a swappable interface: Anthropic, OpenAI, local (`llama-server` + Qwen3.5-9B), the user's own Claude Code (`claude -p`, their Claude plan), Gomnote AI (our server, Pro) or "Custom", a service by its base URL and key (`custom`, OpenAI-compatible). `auto` only in the CLI and never picks the last three; the app chooses explicitly, default `local` | [0008](docs/decisions/0008-llm-swappable.md) |
| Speakers | Track `me` = Me, split by voice only when people share the mic (one room, or the user says so); `them`/`mixed`: CAM++ + clustering, names from saved voices. Names from the call app are only provisional names/suggestions | [0009](docs/decisions/0009-speakers.md) |
| Output | 1 markdown file per meeting in 1 folder (+ `.note.json`) | [0010](docs/decisions/0010-output-markdown.md) |
| Trigger | Manual click to record. Meeting detection by the app holding the mic (on by default) **only asks**, never records on its own. No calendar | [0011](docs/decisions/0011-meeting-detection.md) |
| License | MIT + CLA; no GPL/AGPL/LGPL, no Commons Clause | [0012](docs/decisions/0012-license-policy.md) |
| Benchmark | In the private repo `gomnote-lab`, not here | [0013](docs/decisions/0013-benchmark-in-lab.md) |
| Pro | Paid features need our server (private repo `gomnote-cloud`), which checks the rights; the client part is here, MIT, shown with a lock. On-device features stay free | [0014](docs/decisions/0014-pro-server-side.md) |

Confirmed libraries (no GPL/AGPL/LGPL): whisper.cpp `whisper-server` (MIT, child process over HTTP),
`onnxruntime-node` + Silero VAD (MIT) + DTLN-aec (MIT), macOS `afconvert` / Windows Media Foundation (`tools/audio-convert`) for decode/encode (no ffmpeg),
`opusscript` (MIT, libopus BSD-3 as WASM) + a self-written Ogg demuxer, `@anthropic-ai/sdk` (MIT).
Opus encoding also uses `opusscript` + a self-written Ogg muxer, not a native module like `@discordjs/opus` (it would need
rebuilding for Electron's ABI; for 16kHz mono WASM is more than enough). Electron 45 is a devDependency (MIT).

## Out of scope for v1 — do not build, even if it seems worth it

- Calendar. Meeting detection only by the app holding the mic and the browser tab URL (`src/{domain,adapters}/meeting-detect/`).
- Live transcript, partial results, self-rewriting text with whisper. The only exception: Soniox real-time.
- Echo cancellation **while recording** (the live transcript, or through the system's voice processing). After the meeting it is done: [docs/design/echo.md](docs/design/echo.md).
- Guessing a speaker's name when the voice has no name yet and the call app gives no name either (see "Speaker names from the call app" in
  [docs/design/speakers.md](docs/design/speakers.md)).
- Account/login/sync, Notion/Slack integration. The only exception: Pro features the project owner has decided on, built on the framework in
  [docs/design/pro.md](docs/design/pro.md).
- Auto-update on Windows or from source: only **notify of a new version** (read `https://notes.gomnote.app/v1/latest.json`, banner + tray line). The installed app on
  macOS updates itself, never during a recording or while notes are made. See "Update notice" and "Self-update" in [docs/design/app.md](docs/design/app.md).
- GPU fallback, RTF measurement, automatic model downgrade.
- Fancy UI. App = tray icon + window (sidebar with the meeting list + details on the right). No account, no sync, no
  notes editor, no editing of the transcript. Only the "My notes" box (auto-saved, each Enter a line to drag or delete) and editing the summary
  **line by line** (words, delete, add, move, point ↔ action item; of a heading only the words). Formatting in both: bold, italic and bullets (Tab / Shift+Tab), nothing else: [ADR 0010](docs/decisions/0010-output-markdown.md).

## Language layer architecture (the core, 4 layers) — [ADR 0007](docs/decisions/0007-language-layers.md)

```
glossary ─┐
          ├→ [1] prompt biasing  → load terms into whisper initial_prompt
          │   [2] whisper large-v3, language=vi (forced), chunk 25-30s
          │   [3] transcription fix table  → "đét lai" → "deadline"  (deterministic)
          └→ [4] LLM refine  → catch remaining errors from context
              ↓
          clean transcript → only then summarize
```

**Layer 1.** Whisper text context is 448 tokens, `initial_prompt` can only use ~224 tokens →
can't stuff in 500 terms. Must choose per meeting. Write the prompt as **a natural Vietnamese
sentence containing the terms**, not a bare list:
`"Cuộc họp về tiến độ dự án, deadline, KPI và budget."`

**Layer 3.** Normalize by stripping diacritics + lowercase, fuzzy match per word (Levenshtein with a threshold).
Applies only to terms in that meeting's glossary, so it doesn't randomly fix Vietnamese words
that sound similar. Deterministic, 0ms, unit-testable. This layer does most of the work.

**Layer 4.** The prompt must hard-code 2 constraints, because the LLM really wants to violate them:
1. Only fix misheard terms. NO paraphrasing, NO condensing, NO deleting.
2. Keep length and timestamps unchanged.
Run over overlapping windows, never feed the whole meeting at once.

The order 3 before 4 has a reason: layer 3 is free and certain, so it cleans up first; the LLM only handles
what remains and does better when the text is already partly clean.

## Recorder protocol — keep this interface

The recorder must sit behind an interface that speaks JSON-lines, **even though v1 implements it with the Electron API
in-process**. Reason: when we hit the limits of `desktopCapturer` (notification sounds leaking in),
we can replace it with a native helper without changing the layers above. Types: [src/core/recorder.ts](src/core/recorder.ts);
JSON-lines transport for the helper: [src/adapters/recorder/native-helper/jsonl.ts](src/adapters/recorder/native-helper/jsonl.ts); sink = `RecordingSession`.

```
{"t":"pcm","track":"me"|"them","ms":<startMs>,"n":<samples>}   // float32 LE 16kHz mono
{"t":"level","me":0..1,"them":0..1}                            // 10 times/second
{"t":"warn","code":"no-system-audio"|"device-changed"|"no-mic"}
```

Write 2 separate Opus files: `me.opus` and `them.opus`.
- Flush **one page every second** — a crash or the machine sleeping still keeps what was captured
- Gaps (startup, device change, the app down after a crash) are written as **silence**, so time in the file matches
  meeting time. Otherwise every timestamp in the transcript later is wrong
- Crash restart, or "Continue recording" after a stop → `me.N.opus`, with a `join` command to stitch them back. A break the user took
  is left out, not silence ([docs/design/recorder.md](docs/design/recorder.md))

## Known pitfalls — don't step on them again

1. **A macOS aggregate device must have drift compensation on.** Without it, mic and system
   audio drift apart; after 30 minutes the transcript is off by a few seconds.
   ⚠️ With `desktopCapturer` (the v1 decision) **there is no aggregate device**: the mic (getUserMedia) and
   loopback (ScreenCaptureKit) are 2 independent streams → they still drift, but we must compensate ourselves by
   comparing the sample count with the clock (`ms`) and pad/drop.
   → Implementation: 2 tracks share 1 AudioContext at 16kHz (same clock → me/them don't drift relative to each other);
   `ms` comes from the audio clock anchored to the wall clock; `domain/recorder/aligner.ts` pads/drops when off by > 150ms.
   The pad/drop counts are stored in `session.json` → `align` to measure real drift.
2. **ggml/whisper.cpp: limit to 4 threads.** More than that and spinning threads slow it down
   5–200×. Very counter-intuitive. (`config.ts` throws if > 4.)
3. **Whisper looping endlessly = wrong language**, almost always. Needs a detector for this.
   (`domain/asr/hallucination.ts`; a looping chunk is rerun once, without prompt, T=0.4.)
4. **Whisper hallucinates heavily on short chunks and silent stretches.** Silero VAD reduces it
   but not completely. Long chunks help a lot. (Long silences inside a chunk are collapsed to 1s.)
   It also happens on **real speech**: the whole chunk becomes "Hãy subscribe cho kênh…", the filter drops it → speech is lost. A chunk with ≥ 4s
   of speech (VAD) that has < 50% left after dropping hallucinated sentences is rerun once like pitfall #3 (`hallucinatedOverSpeech`);
   the rerun only wins if it keeps more speech. Speech can also vanish with no such sentence: ≥ 8s with < 1.8 words/s is rerun too (`tooFewWords`, docs/design/asr.md).
5. **The mic picks up the speakers if no headphones are worn** → the `me` track contains other people's voices.
   Removed after the meeting, before ASR (`pipeline/stages/echo.ts`, docs/design/echo.md); the live transcript still has them.
6. **`desktopCapturer` loopback also captures notification sounds and Spotify**, no isolation per
   app. Accepted in v1; VAD + the hallucination filter handle most of it.
7. **Cutting chunks at fixed times splits words.** Must cut by VAD.
8. On Windows: Teams plays audio to the **default communication device**,
   not the default output. And process loopback (`PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE`)
   can't capture Teams. Noted for later.

---

## Development notes

### Commands
```bash
npm run app                           # scripts/bootstrap.mjs (npm install + setup:whisper/llama + mic-watch, Windows: + audio-convert, each only if missing or its tag changed) → build → scripts/run-app.mjs (macOS: run-app.sh via `open`, see below; Windows: vendor/<Name>/<Name>.exe from make-bundle-windows.mjs). Windows: missing git/CMake/VS Build Tools/Vulkan SDK are offered for install with winget (scripts/windows-tools.mjs)
npm run setup:whisper                 # scripts/setup-native.mjs: build whisper-server (pinned tag; Metal, Windows: Vulkan or CPU) → vendor/; --if-needed = skip if built from this tag (bin/*.tag)
npm run setup:llama                   # build llama-server (pinned tag, same backends) → vendor/ (local LLM); --if-needed likewise
npm run cli -- models pull large-v3 silero-vad campplus dtln-aec-1 dtln-aec-2 qwen3.5-9b
npm run cli -- run meeting.m4a --topic du-an-a      # layer 4 + summary: Anthropic if there is a key, otherwise local
npm run cli -- run meeting.m4a --llm local          # force the local LLM (auto | anthropic | openai | local)
OPENAI_API_KEY=… npm run cli -- run x.m4a --llm openai --llm-model gpt-6-luna
npm run cli -- run --me me.opus --them them.opus --topic du-an-a,khach-hang-b
npm run cli -- run x.m4a --no-llm --model small     # fast run, no API calls
npm run cli -- run x.m4a --prompt-text "Họp về …"   # send exactly this sentence as initial_prompt (asr.promptText), tags still feed layer 3 (used by lab)
npm run cli -- run x.m4a --topic du-an-a --about "Review tiến độ dự án khách hàng ABC"   # context: start of the layer 1 sentence (topic sentence)
npm run cli -- prompt --topic du-an-a,khach-hang-b [--terms x] [--about "…"] [--json]   # print the layer 1 sentence the app builds for these tags (lab uses it as the starting point for hand-written prompts)
                                                   # --json adds refineSystem = the layer 4 prompt in use (config llm.refineSystem, empty = REFINE_SYSTEM)
                                                   # and summarySystem = the summary prompt in use (config llm.summarySystem, empty = SUMMARY_SYSTEM)
npm run cli -- summarize --transcript x.note.json [--notes notes.md] [--llm local] [--template daily] [--templates templates.json] [--trace] [-o r.json]   # summarize only, from an existing transcript, JSON to stdout (used by lab; --trace includes prompt/output of each call)
npm run cli -- config [--config f]                 # print the effective config (defaults + file) as JSON (lab uses it to know "as the app does")
npm run cli -- live-context --transcript x.json --at 240 [--topic t] [--terms …] [--llm …] [--no-llm]   # guess the context from the first N seconds (terms heard + 1 LLM pass), JSON: prompts.heard + prompts.options[{about,score,prompt}]; no --topic = a meeting with no terms yet, as in the app (used by lab `context`)
npm run cli -- live-terms --transcript x.note.json [--topic t] [--terms x] [--notes f] [--step 30]   # term suggestions during recording, simulating a user who clicks "Use" on all: JSON { used: [{at, kind, term, heard?}], terms } (used by lab)
SONIOX_API_KEY=… npm run cli -- run x.m4a --engine soniox   # ASR via Soniox (cloud), see "Soniox" below
GOMNOTE_SCREENSHOT=/tmp/a.png GOMNOTE_SCREENSHOT_VIEW=<settings[:models|terms|templates|profile]|contacts|terms|live|live:context|prompt|prompt:stop|folder:<id>|id|id:notes|id:speakers|id:compare|id:play|id:steps|id:processing> GOMNOTE_RECORDINGS_DIR=… GOMNOTE_OUTPUT_DIR=… ./scripts/run-app.sh  # screenshot the UI then quit, isolated
# add GOMNOTE_SCREENSHOT_CLICK='[data-action="docMenu"];[data-action="resummarizeMenu"]' to click (open a menu) before the screenshot
# add GOMNOTE_SCREENSHOT_SCALE=2 for a Retina 2x image (2240×1440) whatever the display (README screenshots: docs/screenshots/)
GOMNOTE_SELFTEST=10 GOMNOTE_RECORDINGS_DIR=/tmp/x ./scripts/run-app.sh  # record 10s then quit; isolated, doesn't touch the running app
GOMNOTE_SCREENSHOT=/tmp/o.png GOMNOTE_SCREENSHOT_VIEW=onboarding:<1-4|welcome|models|permissions|you> GOMNOTE_RECORDINGS_DIR=… ./scripts/run-app.sh  # screenshot 1 onboarding step
# add GOMNOTE_RAM_GB=8 / GOMNOTE_FREE_GB=6 (free disk) to see what the "models" step proposes on another computer (GOMNOTE_MODELS_DIR=<empty folder>: no models yet)
./scripts/first-run.sh [folder]       # open the app as on a new machine (separate app home/recordings/notes, runs alongside the real app) → real onboarding
GOMNOTE_UPDATE_URL=http://127.0.0.1:8765/latest.json GOMNOTE_SCREENSHOT=/tmp/h.png GOMNOTE_RECORDINGS_DIR=… ./scripts/run-app.sh  # try the "new version" banner with a fake latest.json
GOMNOTE_ONBOARDING=1 ./scripts/run-app.sh   # force onboarding on real data (or menu Gomnote → Welcome guide…)
npm run cli -- run --session <recording folder>     # reprocess a session (auto join if there is me.N.opus)
npm run cli -- join <recording folder>
npm run cli -- export-audio --session <recording folder> -o x.m4a   # the whole meeting as 1 file (app: Export → Export recording)
npm run cli -- import file.m4a --title "…" --topic du-an-a  # create a meeting from an existing file (shows in the app; 1 mixed track, `source` in session.json)
npm run cli -- record --mock meeting.m4a              # audio-mock: file instead of a device → recording session (recorder → opus), prints the folder
npm run cli -- record --mock me=a.wav,them=b.opus --speed 1   # 1 = real time, 0 (default) = as fast as possible
GOMNOTE_AUDIO_MOCK=meeting.m4a GOMNOTE_RECORDINGS_DIR=/tmp/x GOMNOTE_SELFTEST=150 ./scripts/run-app.sh  # app records from a file (+ near-live)
npm run cli -- live --session <folder>                # near-live worker (the app runs it while recording; stop with SIGTERM/closing stdin)
npm run cli -- run --session <dir> --no-live          # ignore live.jsonl, re-transcribe everything ("Recreate notes" uses this flag)
npm run cli -- run --session <dir> --summary-only     # only re-summarize from the transcript of the version being viewed, no ASR ("Summarize again" uses this flag)
npm run backup                        # zip recordings + data/ + folders/config + notes/ → backup/ (no secrets.json, dataset); stops if recording
npm run restore -- [file.zip] [--overwrite]   # extract onto this machine: only adds meetings not present; differing glossary/voices/config keep this machine's version (unless --overwrite, old version → .before-restore-*); the app must be closed
./scripts/with-keys.sh <command>       # run a command with the keys saved in the app (Electron decrypts safeStorage, passes them via env like the app's childEnv; never prints/writes keys)
./tools/mic-watch/build.sh            # meeting detection helper (Swift, CoreAudio) → vendor/mic-watch; `vendor/mic-watch --once` prints which app is using the mic
node tools/mic-watch/build-windows.mjs  # same helper on Windows (C++, WASAPI) → vendor/mic-watch.exe; `--once` likewise, `--tabs chrome.exe` = address of the tab in front (UI Automation)
node tools/audio-convert/build-windows.mjs  # Windows only: decode m4a/mp3…, encode AAC (C++, Media Foundation) → vendor/audio-convert.exe
npm test                              # vitest (pure logic: chunker, layer 3, filter, validator, recorder)
npm run typecheck                     # src (main + renderer) and test (tsconfig.test.json)
npm run lint                          # Biome lint, warning = FAIL
npm run format                        # Biome format (140 columns, CSS not formatted); CI checks with format:check
                                      # CI (.github/workflows/ci.yml, by hand only): typecheck + lint + format:check + test + licenses
npm run release                       # release/*.dmg + .zip (self-update), Developer ID + notarized (needs an Apple Developer account); -- --adhoc to only try the packaging. docs/design/release.md
                                      # Windows: release/*-x64-setup.exe (NSIS), needs a code signing certificate; -- --unsigned without one
npm run licenses                      # generate LICENSES.txt, FAIL if a license is outside the whitelist
```

### Structure
Six layers in `src/`, from inside out: `core/` (types, interfaces, schemas; imports nothing) → `domain/` (pure logic,
**no I/O**) → `adapters/` (implement interfaces, do I/O; file reads/writes in `adapters/storage/`) → `pipeline/` (stage order) →
`app/` (use cases, does not import `electron`) → `electron/`, `cli/` (outermost). `test/` is split by the same layers.
`test/architecture/layers.test.ts` enforces the dependency rules, with no exception list.

Detailed directory tree (which file lives where), the full dependency rules and the single exception (`electron/ipc/views.ts`):
[docs/architecture.md → Directory layout](docs/architecture.md#directory-layout). Adding/moving a module: update it there.

### Design docs — read before changing that area
Details per area (how it runs, reasons, things not tried yet) are in `docs/design/`. When changing an area, read that file first,
and record new decisions **in that file**, not here. Docs describe the current state: no history of changed minds
(old names, "previously it was…", strikethrough, dates the project owner decided). Lessons ("don't do X: Y happened") are kept.
**No quality figures in this repo** (WER, F1, counts of right/wrong, tables comparing models or prompts), in docs and code comments alike: the samples are too small to publish. Write the conclusion;
the figures stay in `gomnote-lab`. Technical limits (RAM, sizes, timeouts, config thresholds) stay.

| Area | File |
|---|---|
| Stage order, progress for the app, VAD | [docs/design/pipeline.md](docs/design/pipeline.md) |
| zod schemas, read/write repos, corrupt files are not overwritten | [docs/design/data-files.md](docs/design/data-files.md) |
| ASR engines, doubtful words, Soniox async | [docs/design/asr.md](docs/design/asr.md) |
| Layers 1/3/4, whisper prompt A/B | [docs/design/language-layers.md](docs/design/language-layers.md) |
| Glossary (A→Z library), meeting terms, suggestions | [docs/design/terms.md](docs/design/terms.md) |
| LLM providers, summary prompt, scoring "Action items" | [docs/design/llm.md](docs/design/llm.md) |
| Summary templates by meeting type | [docs/design/summary-templates.md](docs/design/summary-templates.md) |
| Recorder, capture sources, audio-mock | [docs/design/recorder.md](docs/design/recorder.md) |
| Echo of the speakers in the mic (no headphones) | [docs/design/echo.md](docs/design/echo.md) |
| Near-live, latency valve, Soniox real-time | [docs/design/near-live.md](docs/design/near-live.md) |
| Speakers, voice library, provisional names, names from the call app | [docs/design/speakers.md](docs/design/speakers.md) |
| Meeting detection | [docs/design/meeting-detect.md](docs/design/meeting-detect.md) |
| Model registry, RAM gate, CoreML | [docs/design/models-ram.md](docs/design/models-ram.md) |
| App layer, Electron, IPC, renderer, i18n, onboarding, folders | [docs/design/app.md](docs/design/app.md) |
| Release build (.dmg, Windows installer), signing, permissions across updates | [docs/design/release.md](docs/design/release.md) |
| Pro features: account, entitlements, lock | [docs/design/pro.md](docs/design/pro.md) |
| Gomnote AI: our own speech and text models for Pro, through our server | [docs/design/cloud-llm.md](docs/design/cloud-llm.md) |
| Sync between a user's computers (built, in use on two computers; load test on Cloudflare before release) | [docs/design/sync.md](docs/design/sync.md) |
| My notes, versions, comparison, action items, player, audio and PDF export | [docs/design/notes.md](docs/design/notes.md) |

Overview for contributors: [docs/README.md](docs/README.md).

### Mandatory technical rules

1. **Mic: do NOT enable voice processing, do NOT take the "communications role".** The call app (Teams/Meet/Zoom)
   holds the mic at the same time; if we enable voice processing, both sides fight over processing the mic and one side
   goes mute (usually the call app; the user only notices mid-meeting). The call app must keep its mic configuration exactly
   as before Gomnote ran. Implementation: `getUserMedia` with `echoCancellation/noiseSuppression/
   autoGainControl/voiceIsolation: false`. If any of them is on, Chromium opens the mic through macOS
   VoiceProcessingIO (equivalent to the communications role on Windows). After opening, `getSettings()` is checked again:
   if any processing is on, **release the mic immediately** + warn `no-mic`. A future native helper (AVAudioEngine) is the
   same: leave it as is, no `setVoiceProcessingEnabled`.
2. **While recording, the app does NOT play any sound.** Loopback captures everything sent to the speakers, including
   Gomnote's own sounds, and desktopCapturer can't exclude our own process. No notification sounds
   (`silent: true`), no start/stop beep, no playback. Inform the user visually (tray title,
   level meter, app window). The capture AudioContext uses `sinkId: {type:"none"}`, so it opens no output device.
3. **ASR always sits behind the `AsrEngine` interface (`src/core/asr.ts`; adapter chosen in `src/adapters/asr/engine.ts`), speaking HTTP.** A local engine runs as a
   server on 127.0.0.1 with a **random port**; audio is sent as a multipart POST, JSON comes back. Local
   (`whisper-local`) and cloud (`openai-compatible`) are two adapters of the same interface, chosen by
   `asr.engine` in config. The pipeline never calls a specific engine. Reason: benchmarking 4 engines must
   be just a config change.
4. **whisper: `beam_size=5`, `no_language_probabilities=true`.** Language is already forced (`vi` or `en`); without the second flag,
   whisper-server's `verbose_json` still runs `whisper_lang_auto_detect`, i.e. 1 extra encoder pass per request.
   Dropping that pass pays for what beam 5 costs over greedy. Set both as server flags (`-bs 5 -nlp`) and per request.
5. **License: also block "MIT + Commons Clause"** (forbids selling a product whose value derives mainly from that software;
   the repo still says "MIT", so it slips through easily). Must read the **actual license file**, not just the `license` field.
   `npm run licenses` = `scripts/licenses.mjs`, no external tool (license-checker is unmaintained and
   pulls in a vulnerable glob): (1) the `license` field of every production package is an SPDX expression in the whitelist
   (`scripts/spdx.mjs`; `WITH` is not auto-accepted), (2) read LICENSE/COPYING/NOTICE
   of every package, including dev and nested packages; catch Commons Clause, BUSL, SSPL, Elastic, PolyForm,
   non-commercial, the GPL family). Results read by hand are recorded in `scripts/license-review.json`, keyed by `name@version`
   (bumping the version means reading again). A production package with no license file FAILs until the
   upstream license is read and recorded in the review. (3) Generate `LICENSES.txt`: each production package + full license text (shipped with the app).
   Native code bundled with an npm package where the package doesn't include notices (currently: `onnxruntime-node` → `libonnxruntime.dylib`):
   `LICENSE` + `ThirdPartyNotices.txt` of the exact version live in `third_party/onnxruntime-<ver>/` (taken from the PyPI wheel because
   the GitHub repo microsoft/onnxruntime has no files for this version; how to get them is in `third_party/README.md`), and must ship with the app.
   Bumping the version without that folder → `npm run licenses` FAILs.

### Additional architecture decisions

1. **audio-mock**: `MockFileSource` plays a file instead of a device; tests and CI take the same path recorder → aligner → opus → session
   as a real meeting. Details: [docs/design/recorder.md](docs/design/recorder.md).
2. **Redemption 600ms** (`vad.redemptionMs`): a hesitation mid-sentence doesn't become a chunk cut point. [docs/design/near-live.md](docs/design/near-live.md).
3. **Near-live has a safety valve based on latency, not RTF**: 2 consecutive samples > 3 minutes and rising → stop transcribing during the meeting,
   unload whisper, notify via banner; retry after 10 minutes without incident. [docs/design/near-live.md](docs/design/near-live.md).
4. **No CoreML, Metal only** (measured: the first load compiles for tens of minutes). Add it only when whisper.cpp/macOS changes how loading works (no longer compiling for tens
   of minutes each time) **and** measurements show ASR ≥ 1.5× faster with no worse transcript. [docs/design/models-ram.md](docs/design/models-ram.md).
5. **Benchmark lives in the private repo `gomnote-lab`, not in this repo** ([ADR 0013](docs/decisions/0013-benchmark-in-lab.md)).
   Don't add measuring tools here. The lab calls the CLI as a black box, so keep what it uses stable:
   `run` with `--config -o --title --no-summary --dataset-no-audio --model --engine --no-prompt --prompt-text --topic
   --terms --about --no-lexicon --llm --llm-model --no-llm`, the `join` command, `prompt --json`, `config`, `live-terms`, `live-context`
   (`--transcript --at --config --llm --llm-model`, JSON `prompts.heard`/`prompts.options[].prompt`/`checked`/`llm`), `summarize` (`--transcript --notes --config
   --llm --llm-model --trace`, JSON to stdout, config `llm.summarySystem`, log line `summary: plan …`), `scripts/with-keys.sh` and the dataset files
   (`raw`/`lexicon`/`final.json`). Changing any of these means updating the lab's `src/gomnote.ts` at the same time.
6. **RAM: sequential, checked explicitly** (`acquireModelRam`, `adapters/models/ram.ts`): a machine-wide model lock + compare the need with
   free RAM before spawning whisper/llama; if short, a `RamError` with concrete numbers, no negotiation.
   [docs/design/models-ram.md](docs/design/models-ram.md).

### Rules
- **Commit messages are written in English** (subject and body), even when the change is about Vietnamese text; quoted
  Vietnamese data (transcript, prompt examples) may stay as is. Commit author email in this repo: `hello@gomnote.app`.
- Don't add GPL/AGPL/LGPL or Commons Clause dependencies. `npm run licenses` must pass (see point 5 above).
- Don't hardcode transcription variants in source — only in `data/` (`data/lexicon/*.json`: general set + industry sets).
- Layer 3: words ≤6 characters (after normalization) only match exactly; to catch short variants, add them to data.
  (Seen: "đẹp lại" ≈ "đét lai" → wrongly fixed to "deadline".)
- whisper-server with `verbose_json` turns on token timestamps and by default **splits segments at 60 characters by token**: mid-word
  ("trạng" | "thái"), sometimes mid UTF-8 character (the server replaces it with "�", bytes lost), and it splits hallucinated sentences in two
  so the filter misses the tail ("video hấp dẫn"). Send `max_len=10000` (= off). The decoded text is the same,
  differing only at exactly those broken spots. `joinSplitWords` / `joinSentences` (pipeline/transcribe.ts) stay as a safety net.
- Chunks compress long silences to 1s, so one whisper segment can span 1 minute of meeting and get a wrong timestamp.
  `splitAtGaps` splits by per-word timestamps, using **DTW** (`-dtw <preset> -nfa`, preset per model in
  `adapters/models/registry.ts`). Token timestamps are usually too coarse for this. DTW requires flash attention off: ASR is slower.
  Groups of ≤ 2 words are unreliable (the first word of a segment often gets an early timestamp) → merged into the next group.
- Layer 3: the term name itself (not the variants in data) **does not match Vietnamese words with diacritics**. Seen:
  without diacritics "rồi" = "roi" = "ROI" → every "rồi" became "ROI". Variants with diacritics ("rô ai") still match.
- Layer 3: the match window is 1 word longer than the term (to catch "lan đing pết"), but **an edge word that contributes nothing must not
  be swallowed**. Seen: "2 QA, landing page" → "2 landing page" ("QA" lost).
- Dataset logging is **off by default** (a build installed from GitHub must not copy meeting audio on its own).
  Turn on: `--dataset`, `--dataset-no-audio` (the lab uses this flag, so it still gets a dataset) or `dataset.enabled` in config. Stored locally only, never uploaded/committed.
- **CI does not run on GitHub by itself** (`ci.yml` has only `workflow_dispatch`): run typecheck, lint, format:check, test and licenses locally before
  pushing or merging, also for other people's PRs. Don't start CI on GitHub, or suggest it, unless the project owner asks.
- Every PR needs the CLA before merge: commit status `CLA`, set by `scripts/cla.mjs` (`.github/workflows/cla.yml`); signatures are on the `cla-signatures` branch.
- Run the app via `scripts/run-app.sh` (`open`), **not** `electron .` from a terminal: macOS grants the Microphone /
  "System audio recording" permissions to the responsible process; when run from VS Code, VS Code must have the permission; without it
  the loopback track goes `ended` and **fails silently with no error**. The `no-system-audio` warning panel shows when this happens.
  The bundle opened is `vendor/<APP.name>.app` (`scripts/make-bundle.sh`): a copy of Electron.app with a changed Info.plist
  (name, bundle id `local.<APP.id>`, Vietnamese permission-request strings) + `.icns` from `assets/icon.png`, executable renamed to `<APP.name>`
  and the bundle re-signed ad-hoc with identifier `local.<APP.id>`: with Electron's own signature (`Identifier=Electron`, Info.plist not bound)
  the macOS permission prompts say "Electron". **Rebuild only when inputs change** (Electron version, icon, name/id, script):
  the Microphone/System audio recording/Automation permissions are tied to the bundle. Menu bar icon: `assets/trayTemplate{,@2x}.png` (black + alpha).
- `afconvert` sometimes outputs WAV `WAVE_FORMAT_EXTENSIBLE` (0xFFFE, when the source file has a channel layout, seen with m4a):
  the real format is in the SubFormat GUID. `adapters/audio/wav.ts` reads both.
- A mic of absolute zeros = macOS is holding the mic (closing the MacBook lid turns off the built-in mic, or the permission is missing) →
  warn `no-mic`. A real mic always has background noise.
- getDisplayMedia's video is the frames of the hidden capture window itself (no Screen Recording permission needed);
  `GOMNOTE_CAPTURE_VIDEO=screen` to use the screen source if Electron changes behavior.
