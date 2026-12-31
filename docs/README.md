# Gomnote documentation

Read in this order if you are new to the project.

| Doc | Contents |
|---|---|
| [architecture.md](architecture.md) | Overview: the processes, the layered `src/` layout, data on disk, where to change things when adding something |
| [glossary.md](glossary.md) | Internal vocabulary (layers 1–4, near-live, track, session…) and where each lives in the code |
| [decisions/](decisions/) | Settled architecture decisions (ADR). To change one: open an issue with measurements first |
| [design/](#design-by-area) | Design by area: how it runs, why, what is not tried yet |

Setting up the environment and review rules: [CONTRIBUTING.md](../.github/CONTRIBUTING.md). Reporting vulnerabilities: [SECURITY.md](../.github/SECURITY.md).

## Design by area

| Area | File |
|---|---|
| Order of the post-meeting steps, progress for the app, VAD | [design/pipeline.md](design/pipeline.md) |
| Data files: schemas, repos, corrupt files are never overwritten | [design/data-files.md](design/data-files.md) |
| Recorder: 2 Opus tracks, sources, audio-mock | [design/recorder.md](design/recorder.md) |
| Speech recognition: engines, doubtful words, Soniox | [design/asr.md](design/asr.md) |
| Near-live (whisper) and real-time (Soniox) | [design/near-live.md](design/near-live.md) |
| Language layers 1/3/4 and whisper prompt A/B | [design/language-layers.md](design/language-layers.md) |
| Terms, groups, suggestions | [design/terms.md](design/terms.md) |
| LLM: providers, summary prompt | [design/llm.md](design/llm.md) |
| Summary templates by meeting type | [design/summary-templates.md](design/summary-templates.md) |
| Echo of the speakers in the mic (no headphones) | [design/echo.md](design/echo.md) |
| Speakers: voices, voice library, provisional names | [design/speakers.md](design/speakers.md) |
| Models and RAM | [design/models-ram.md](design/models-ram.md) |
| Meeting detection | [design/meeting-detect.md](design/meeting-detect.md) |
| App: use-case layer, Electron, IPC, UI, i18n, onboarding | [design/app.md](design/app.md) |
| Notes: my notes, versions, action items, playback, audio and PDF export | [design/notes.md](design/notes.md) |
| Release build (.dmg, Windows installer): signing, notarization, permissions across updates | [design/release.md](design/release.md) |
| Pro features: account, entitlements and the lock | [design/pro.md](design/pro.md) |
| Gomnote AI: our own speech and text models for Pro, through our server | [design/cloud-llm.md](design/cloud-llm.md) |
| Sync between a user's computers (built, in use on two computers; load test on Cloudflare before release) | [design/sync.md](design/sync.md) |

## Writing docs

- English, short sentences. Keep code names as they are (`SessionRepo`, `asr.engine`). Vietnamese speech, transcript and
  prompt examples stay in Vietnamese (they are data).
- The project README exists in two languages: [README.md](../README.md) (Vietnamese, the default) and
  [README.en.md](../README.en.md) (English). Change one, change the other in the same PR. Each has its own screenshots in `docs/screenshots/`
  (`vi-*`, `en-*`): the interface and the meetings in them are in the language of that README.
- Describe the current state. Don't record a history of changed minds ("previously…", strikethrough, decision dates): history lives in git.
  Lessons ("don't do X: Y happened") stay.
- **Quality results are not published**: no scores (WER, F1), no counts of right and wrong, no tables comparing models or prompts. Ours come from a few meetings, too small a sample to stand as figures.
  Write what they decided and why; the figures stay in the private benchmark repo ([ADR 0013](decisions/0013-benchmark-in-lab.md)), where "gomnote-lab #N" is experiment number N.
  Technical limits (RAM, sizes, timeouts, thresholds in config) stay: the code depends on them.
- Proper names (companies, products, people) and telltale in-house terms taken from real meetings are replaced with made-up or
  neutral ones before going into docs or tests (SkyTalk, Nova Mobile, Lumen, onboarding…), also inside quoted prompt sentences.
- Real meetings are named by length or kind ("a 51-minute meeting"), never by date, title or file name, and nothing said in them is quoted: in docs,
  code comments and test data alike. An example sentence is made up.
- Anything not tried/not measured yet is marked clearly "not tried yet" / "not measured yet", so readers don't assume it's done.
- Changing a settled decision: update the ADR in `decisions/` to match the new decision, with the reason.
