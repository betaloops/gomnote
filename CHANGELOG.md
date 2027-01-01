# Changelog

Notable changes to Gomnote. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
versioning follows [SemVer](https://semver.org/). Before 1.0, a minor release may change data formats (always with a migration).

## [Unreleased]

### Features
- "Send feedback…" in the profile menu: report a problem or suggest something from inside the app, with or without an account. It sends what you write, your email if you want an answer,
  and the versions of the app and your system. Nothing from your meetings.

### Changed
- Electron 45.8.3, with the fixes Chromium published since 45.2.3.

## [0.2.0] — 2026-12-31

### Features
- Optional account: sign in with Google in Settings → Profile. Your name and "About you and your work" are then the same on all your computers.
  Everything on the device still works without an account, and signed out the app only asks our server for the newest version. `GOMNOTE_CLOUD_URL=` (empty) runs the app without it.
- Sync between your computers (Pro, free during Early Access: [gomnote.app/pro](https://gomnote.app/pro)): transcripts, summaries, "My notes", folders, terms,
  templates and contacts. Off until you turn it on in Settings → Sync.
  - Encrypted on the device before it is sent; the server has no key. A recovery code opens the data on another computer. Recordings are never sent.
  - Settings → Sync lists what syncs. "My notes", terms, templates and contacts (with voice data) can each be turned off, per computer.
  - Works offline. Edits made on two computers are merged; two edits of the same place in "My notes" are both kept.
  - "Keep only on this computer" leaves a meeting out. Deleted meetings can be restored for 30 days (notes, not the recording).
  - Settings → Sync lists your computers and when each last synced. From there: remove a computer, make a new recovery code, turn sync off, delete the synced data.
- Gomnote AI (Pro): speech recognition, proofreading and summaries in the cloud without an API key, chosen in Settings → AI models. Each comes as Max (recommended) and Fast.
  The text, or the audio when it is the speech model, goes through our server to outside AI services; the server keeps none of it, only how much was used.
- Meetings in one room: when nobody is on the computer's side, the voices on your mic are told apart, and you can name them. "Several people share this mic" does the same for a call you join together.
- No headphones: the sound of your speakers is removed from the mic before the notes are made, on your computer. The other side's words no longer turn up as "Me", and what you said over them is kept.
  The recording itself is not changed.
- Export a meeting as a PDF: summary, transcript, "My notes".
- Edit the summary line by line: click the words to change them; the grip before a line deletes it, adds one below, or turns a point into an action item and back. Drag the grip to
  move a line, also between sections. "Undo" after deleting or moving. A summary you edited is kept when you summarize again.
- "My notes" line by line: drag a line by its grip, delete it, or add it to the action items.
- Bold and italic in the summary and "My notes": select words, or ⌘B / ⌘I.
- Summaries: one line per point. Only a point with several items to look up or compare (prices, clauses, options) lists them indented below it.
- Bullets with Tab and Shift+Tab: in "My notes" a line becomes a bullet, then goes deeper; in the summary, the line being edited goes under the one above. "- " at the start of a
  note is a bullet too.
- Ask the AI about one line of the summary: check it against the transcript, or make it shorter. It shows the change and the sentences it rests on; you decide.
- "Custom" in Settings → AI models, for the speech model and the text model: any OpenAI-compatible API by base URL and key (OpenRouter, Groq, Ollama, LM Studio…). One service can do both.
- Claude Code as a choice for proofreading and summaries: uses your own Claude plan, no API key.
- First step towards Windows (x64): builds and runs from source, meeting detection, m4a/mp3 import and recording export included.
  - An installer for the current user, no administrator needed. Updating or uninstalling keeps recordings, notes and models.
  - The app has its own executable, with Gomnote's name, icon and version in the taskbar, Task Manager, notifications and About.
  - Shortcuts use Ctrl, and texts name Windows' own places (Windows Settings, Recycle Bin, the icon near the clock).
- Profile button at the bottom of the sidebar, with profile, plan and settings. The plan is also in Settings → Profile.
- The bottom of the sidebar shows the version of the app, in one row with the state of sync.
- The installed app on macOS updates itself: it downloads a new version in the background, never during a recording, and installs it when you quit or click "Restart now".

### Changed
- The welcome guide asks before downloading the AI models, and says how much. "Later" puts them off: recording works, and the notes are made once the models are here. Only two small ones (30 MB) always download by themselves.
  - With a Claude plan or an API key, only the speech models are downloaded (3.1 GB instead of 8.8 GB).
  - Speech recognition can be Soniox or Gomnote AI instead: then Whisper is not downloaded. Gomnote AI can also write the summaries. It needs Pro; the guide says how to get it.
  - On a computer with less than 16 GB of memory it proposes the speech models only. It also says when the disk is too full.
- Local summary model chosen but not downloaded: the meeting still gets its transcript, instead of an error.
- Settings → AI models is one short page: a Speech model and a Text model, each with a service and a model to pick, and one line about it.
  - A choice takes effect at once. The key can come later; until then the model on your computer does the work, and the page says so.
  - Only the services you use are listed. The key is pasted on the page, without a dialog.
  - "Claude" uses your Claude plan through Claude Code; "Anthropic API" uses an API key, billed by use.
  - A model that is not on your computer downloads when you choose it and takes over when it is ready.
  - Removing a key keeps your choice.
- The Anthropic API uses Claude Opus 5.6 by default; Haiku 5.5 is no longer offered.
- The check for a new version asks `https://notes.gomnote.app/v1/latest.json`. The old address leads there, so 0.1.0 still gets the notice.
- An action item is ticked by its box only; a click on its words edits them.
- Action items name the owner first, in brackets. Each person has one avatar colour.

### Fixed
- Installed app: another program on the computer could start it with its own code and so use its microphone permission. The switches that allowed it are off. On macOS the installed app no longer starts with command line switches.
- After a crash, the speech or language model could stay in memory. It is unloaded when the app opens again.
- Speech that came back much too short from Whisper (half a minute as one short sentence) is recognized once more, during the meeting and after it.
- A timestamp in the summary shows, highlights and plays the sentence it belongs to. It was often the one before.
- Notes in English call a voice without a name "Speaker 1", not "Người mới 1". Notes made before keep the old label until you summarize again.
- With the interface in English, the built-in summary templates show their sections and instructions in English, in the list and when you edit or copy one.
- Command line: two meetings processed in the same minute without `-o` could end up in one note. `run --session` now writes to the meeting's own note, as the app does; other runs get a new name when theirs is taken.
- With a "Custom" speech model, a sentence from the end of the meeting could appear near its start.

## [0.1.0] — 2026-12-20

First release (pre-alpha, runs from source; no signed installer published yet).

### Features
- Desktop app (Electron): records 2 tracks `me` / `them` (mic + system audio, `desktopCapturer`), meeting list by folder,
  AI notes + "My notes", transcript with playback, recording export (.m4a), English / Vietnamese UI, onboarding.
- On-device speech recognition: whisper.cpp large-v3 + Metal, 25–30 s chunks cut by Silero VAD.
  The meeting language is set, not detected: Vietnamese with English mixed in (default) or English. Each meeting keeps its language.
  Cloud options: Soniox (async and real-time), OpenAI-compatible API.
- Transcript during the meeting: near-live (40–60 s delay) with a latency safety valve; real-time with Soniox.
- Four language layers for Vietnamese mixed with English terms: whisper prompt sentence, transcription fix table, LLM refine.
- Topic-based summary + "Action items" as a checklist: Anthropic, OpenAI or local (llama.cpp + Qwen3.5-9B).
  One note version per model; compare transcripts between versions.
- Summary templates by meeting type: General, Daily stand-up, Weekly team meeting, 1:1, Review / feedback, Brainstorm,
  Client meeting, Job interview, User interview. Pick per meeting or set as a folder default;
  "Summarize again" with another template keeps the old version (one version per model + template). CLI: `--template` for `run`, `summarize`, `prompt`.
  - Custom templates: Settings → Summary templates. Name, description, sections (heading, description, repeated section with one per person), own rules.
    Can be duplicated from a built-in template. Stored in `templates.json`; CLI uses `--templates <file>`.
  - Template suggestion, never applied on its own: from a recurring schedule (same weekday and time as an earlier meeting with a chosen template, or a stand-up at the same time every day), or
    from the context guess at minute 4 (when an API is available).
- "Summarize again" only reruns the summary from the existing transcript (no re-transcription, a few seconds to a few minutes);
  "Recreate notes" re-transcribes the whole recording. CLI: `run --session <dir> --summary-only`.
- Speaker separation by voice (CAM++): name a voice once, later meetings recognize it; provisional names by voice during recording.
- Meeting detection (Teams, Zoom, Google Meet) by the app holding the mic: the popup only asks, never records on its own.
- "Terms" section in Settings (the number of terms awaiting review shows on the Settings button): term library sorted A→Z (no groups), search and add boxes, a review queue of terms suggested from
  meetings (they enter the library only when the user clicks "Add"), and an ignored list. Post-meeting term suggestions are on by default
  (`llm.termHints`): only terms said ≥ 2 times; a suggestion close to an existing term asks "Is this “…”, misheard?", and on yes the misheard text
  becomes a variant in the user's transcription fix table.
- Term suggestions during recording (no LLM): new meetings start with no terms; library terms heard with certainty go straight into the whisper
  prompt sentence, doubtful ones ask "Yes" / "No" (text that sounds close to a library term); new proper names/abbreviations only go to the queue
  after the meeting. Terms ≤ 4 characters are not added during recording (lab measurements showed they make whisper repeat errors). After the meeting, the transcription fix table
  also uses every library term said ≥ 2 times (`live.termHints`).
- After the meeting, the opening part (before a context exists, up to 15 minutes) is re-transcribed with a context-aware prompt sentence.
- Filter that drops segments where whisper copies the prompt sentence as speech, and the sentence "hãy đăng kí cho kênh …" ("subscribe to the channel …").
- While notes are being created, the left column lists the steps (load model, transcribe each track, separate speakers, fix terms, refine,
  summarize, save) with ✓ and each step's time, plus the guessed meeting context. When done it collapses to one line; click to see it again.
- Automatic context guess during recording: at minutes 4, 6, 9, 12 and 15, until you pick one, an LLM pass (API) guesses what the meeting is about from
  the transcript and your notes, and adds it to the whisper prompt sentence. The LLM returns JSON: 1–3 contexts with scores and the terms heard; the top-scoring one is used right away, and the user can pick
  another or "None of these". No context input box. CLI: `run --about`, `prompt --about`.
- CLI `live-context`: guesses the meeting context from the first few minutes (terms heard + 1 LLM pass) and prints the whisper prompt sentence
  and each option (for the benchmark repo).
- CLI `live-terms`: simulates term suggestions during recording on a transcript (for the benchmark repo).
- Settings → AI models: choose the meeting language, compare the three best suited speech models side by side, with the full list below; the same
  layout for proofreading and summary. Cost estimate per hour of meeting for the cloud models, from the providers' list prices.
- API keys: all services and their state in one list. Choosing a cloud model without a key asks for it, and the current model stays until the key works.
- Dataset (audio + transcript per layer, on the device only) **off by default**; enable with `--dataset` or `dataset.enabled` in config.
- CLI: `run`, `import`, `record --mock`, `join`, `export-audio`, `models pull`, `prompt`, `config`, `summarize` (summary only from an existing transcript; `--trace` adds the prompt and output of each LLM call).
- Notes are a markdown file (+ `.note.json`), in `notes/` in the app home by default; models in `models/` beside it.
- The summary returns schema-checked JSON (title, action items, content sections); markdown is generated by code, rules are checked in code
  (timestamps, assignees, duplicate items). `summarize` also prints `note` (structured data).
- Update notice: the app reads `https://gomnote.app/latest.json` at launch and daily, shows a bar on the home page + a line in the tray menu
  (clicking "Download" opens the download page; × = later, that version is not announced again). Never downloads or installs on its own. Off: `update.check: false`.

### Infrastructure
- `npm run release` builds a `.dmg` (signed + notarized with an Apple Developer account). An installed app keeps models and notes in
  `~/Library/Application Support/gomnote`. whisper-server, llama-server and mic-watch run on macOS 14 or later, without Homebrew libraries.
- Each meeting has a permanent unique id (`uid` in `session.json`), and the path to its notes is stored relative to the recording folder, so data can be
  moved to another machine.
- Source split into layers `core` ← `domain` ← `adapters` ← `pipeline` ← `app` ← `electron` / `cli`, with a test enforcing the dependency rules.
- Every data file is read through zod, with `version` + migration; a corrupt file is never overwritten.
- CI: typecheck (tests included), lint (no warnings), format (Biome), test, license check (blocks GPL/LGPL/AGPL and Commons Clause); CLA for PRs.
- License check by a dedicated script (`scripts/licenses.mjs`); `LICENSES.txt` holds the full license text of each production package.
- Adapter tests (Anthropic, local LLM, OpenAI-compatible ASR) against fake HTTP servers.
