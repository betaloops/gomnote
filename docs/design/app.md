# App: use-case layer, Electron, UI

The `app/` layer, Electron main, IPC, renderer, UI language, onboarding, folders, new recordings.

Design notes: how this part works and why.
"Not measured yet" / "not tried yet" marks open work. Settled decisions: [../decisions/](../decisions/).

## App layer

- `src/app/` — the app's use cases, one controller/service per file taking its dependencies through the constructor, **no `electron` import**,
  so tests need no Electron (`test/app/app-controllers.test.ts`, `test/app/meeting-service.test.ts`): `store.ts` (the single AppState;
  controllers change it then call `changed()`, the window + tray title follow), `recording.ts` (RecordingSession + sources + live worker), `live.ts`
  (near-live worker: segments, partial text, status), `queue.ts` (queue for creating notes, one session at a time, waits while the live worker holds
  whisper), `cli-runner.ts` (runs the CLI in utility processes: `job` / `pipeline` / `live`, see [below](#cli-children)), `meeting-detect.ts`
  (mic-watch + popup), `ai-settings.ts` (provider, model, engine, Keychain key, `childEnv`), `models.ts` (download/delete/select models) + `model-picks.ts` (what the page says about each model, which one is recommended) + `model-prices.ts` (cost estimate), all for Settings → AI models, + `settings.ts` (writes config.json,
  `KeyStore`), `folders.ts`, `prefs.ts` (app-state.json + window size), `startup.ts` (at app launch: starter glossary,
  provider `auto` → `local`, migrations, half-finished "processing"/"recording" sessions), `meetings.ts` (session.json + `<note>.note.json` →
  list/detail, per-meeting edits), `meeting-service.ts` (rules by app state: no edits while recording/processing,
  "Summarize again" / "Recreate notes" go to the queue, delete folder, export audio and PDF, voices), `onboarding.ts`, `stage.ts` (pipeline events → status line),
  `term-queue.ts` + `terms.ts` (Settings → Terms: library, queue, ignore list; see [terms.md](terms.md)), `live-terms.ts`
  (term suggestions while recording, the "Terms heard" card).

## CLI children

The app runs `dist/cli/index.js` with `utilityProcess.fork` (`app/cli-runner.ts`), never Electron as plain Node: the installed app has that switched off
([release.md](release.md#fuses)), so `ELECTRON_RUN_AS_NODE` and `child_process.fork` from main do not work there. A run from source has no such guard: it would work in dev
and fail once installed. A utility process is not quite a Node child; `cli/host.ts` handles the differences:
- It does not end when there is nothing left to do. Without an explicit exit, a finished pipeline would block the queue forever.
- Output still in the pipe is lost on `process.exit` (more than 64 KB, or the last error line); messages are not. `exit` waits for the output, and the runner waits for the end of
  stdout/stderr, which comes after the `exit` event.
- No stdin and no extra file descriptors: events go as messages, and the live worker is asked to stop with `{ t: "stop" }`. `kill()` ends it by force after about 2 s, too
  soon to unload whisper.
- It dies with the app at once, no code runs: its whisper-server / llama-server would stay in RAM. Their pid is in the model lock, and `reapModelServer` ends them when the app
  quits, at the next launch after a crash, or before the next model load ([models-ram.md](models-ram.md)).

## Electron and renderer

- `src/electron/` — `main.ts` = composition root: reads env/test mode, builds the `app/` controllers, wires them to Electron (tray,
  menu, capture permissions, audio playback protocol, crash recovery dialog, selftest/screenshot, app lifecycle). `main/`: `menus.ts`
  (menu/tray templates), `windows.ts` (app/capture/popup windows), `pdf.ts` (prints a page to a PDF file), `ipc-handlers.ts` (every IPC command, thin: dialogs, Finder/Trash,
  calls into `app/`). Next to `main.ts`: `preload.cts`, `media.ts` (serves audio with Range), `with-keys.ts` (`scripts/with-keys.sh`).
  `renderer/`: `capture.*` (hidden window, capture only), `app.*` (the app window, see [Look](#look): Home = sidebar + list;
  meeting = full window, notes on the left + transcript on the right, closed once there is a summary: [notes.md](notes.md#the-transcript-beside-the-summary); separate Settings. Parts of the design out of scope for v1 are not built:
  sharing, note editor, profile (folders and the UI language choice do exist: see below and `src/core/i18n/`). CSP blocks `style=""` → everything that changes is a class; separate tsconfig
  `tsconfig.renderer.json`; markup is built with the `` html`…` `` tag (`renderer/app/html.ts`): every interpolated value is escaped except `Html` built with that tag; it enters the page
  only through `setHtml`/`replaceHtml`; `trusted()` only for code-generated markup (icons, `markdown.ts` escapes first, then adds tags).)
  The app window is an **ES module without a bundler** (`<script type="module">`, relative imports `./x.js`, imports nothing outside
  `renderer/`): `app.ts` = entry (calls each module's `install…()` in order, receives events from main, first render), `app/` = one
  module per view (`home`, `meeting`, `transcript`, `peek` + `passage` (what was said around a timestamp), `player`, `live`, `settings`, `ai-models`, `ai-connect`, `pdf-dialog`, `feedback`, `onboarding`, `shell`, `profile-menu`, `markdown`, `line-edit`, `line-ask`, `line-drag`, `marks`, `bullets`, `rich`, `notes-edit`, `actions`
  = every user action) + `state.ts` (shared state = **one object `S`**; no module-level `let` anywhere else) +
  `ui.ts` (`tr`, time formatting, icons, toast) + `search.ts` (every search box ignores case and finds marked Vietnamese typed
  without marks; in the transcript, a query typed with marks finds only those marks, so "gặp" does not bring up "gấp"). Modules only declare; DOM listeners live in `install…()`.
  `test/electron/renderer-modules.test.ts` enforces those rules. `capture.ts` / `prompt.ts` are still plain scripts (IIFE).
  Closing the app window = hiding it; recording lives in the capture window, so it is not affected.

### Look

The page is the content, not the containers around it. Every screen follows the same rules (tokens at the top of `app.css`; the detection popup has its own copy in `prompt.css`):

- **Few boxes.** Space and type tell parts apart. A frame (`.group-card`) is only for a list of settings, contacts or speakers, where each row has a control. Lists of
  meetings, the summary, "My notes" and the steps of a run have none. The transcript has the speakers' coloured bubbles, without a frame ([speakers.md](speakers.md)).
- **Two tones**: the page (`--bg`) and what stands beside it (`--side`: sidebar, transcript). They meet without a line. Both are slightly warm, in light and dark.
- **Titles in a serif** (`--title`: Georgia), of a page or a meeting only; everything else is the system font. `ui-serif` and "New York" do not work in Chromium. Georgia is on macOS and
  Windows with every Vietnamese letter; Charter and Iowan Old Style draw the marks of "ư" and "ế" wrong. Its digits are old-style (48 dips below the line).
- **Headings** of groups are small, grey, in sentence case (`.sec`), never in capitals. Weights are 400, 500 and 600.
- **Colour means something**: red = recording, amber = switches and the playback position, a person's colour = their name and what they said. The main button is black (light on dark), one per state.
  Icons are of one colour.
- **One row under the title** (`metaOf`, `.doc-bar`), in every state of a meeting: tabs once there are notes, date (not while the title is still only the date and time, `untitled`), folder, and at its end what this state offers: the recorder
  (time, level, stop), Resume + Create notes, the progress, or the button of the transcript. It stays in sight on scrolling. It is one line: a long
  folder name is cut first; in a narrow column the weekday, the folder's name and the word "Transcript" go; only below that it wraps, from the left.
- **The top bar** has only the way back, Export and ⋯.
- Times are shown short (`clock`: 00:30, 1:02:15); copied text and the .md keep hours (`stamp`).

### Profile button

Bottom of the sidebar (`renderer/app/profile-menu.ts`): avatar with initials, name, and one line below it. That line is, in this order: notes being
created, model download, no summary model, the account's email, the summary model. A badge counts the terms waiting for review.
The state of sync is not in it: it is in the small grey row below ([sync.md](sync.md#what-the-user-sees)), at the left, with the version of the app (`AppState.appVersion`) at the right.

A click opens a card above the button: name with the plan as a small tag ([pro.md](pro.md#entitlements)), email, Upgrade to Pro (not with Pro), Edit profile, Settings (Preferences), AI models with the
model in use, Suggested terms when some wait, [Send feedback](#feedback), Sign in / Sign out.

- Each entry opens one pane; the button never picks a pane by itself. ⌘, still opens Settings directly.
- Email, plan, feedback and sign-in show only in a build with a server; without one the card says "Only on this computer".
- "Sign in…" opens Settings → Profile, not the browser: that page says what the server stores and that the account's profile replaces this computer's.

### Feedback

"Send feedback…" in the profile card opens a dialog (`renderer/app/feedback.ts`): problem, idea or other, a text of at most 4,000 characters, and an email for those who want an answer.
`app/feedback.ts` sends it to `POST /v1/feedback` of the project's server; we read it on the server's admin pages.

- No account is needed, and none goes along: no token is sent. Signed in, the email field starts with the account's address; the user can change or empty it. So the server cannot know that an address is really the sender's.
- Sent along: name and version of the app, system with version and processor, UI language. The dialog names all of it. No log, no settings, nothing about a meeting: a log can hold file names and words of a meeting.
- What is typed stays when the dialog is closed or sending fails, until it is sent or the app quits. It is never written to disk or to the log, and nothing is sent later by itself.
- A feedback sent again unchanged keeps its `id`, and the server keeps it once: the answer to the first try may have been lost.
- The server takes 5 a minute per IP address and 500 a day from everybody (429 `rate_limited`), deletes each after 400 days, and deletes those with the address of an account together with that account.

## IPC

- `src/electron/ipc/` — the main ↔ renderer IPC contract: `contract.ts` (every command: channel, params, result; events pushed by main), `views.ts`
  (data types the renderer receives; `globals.d.ts` only aliases), `args.ts` (zod for params, checked
  at runtime), `main.ts` (`handleIpc`: checks the calling window + params). Handler results are typechecked against `views.ts`. The sandboxed preload cannot
  import, so it asks main for the channel table (`ipc:contract`, sendSync). Adding a command = 1 line in `IpcMethods` + `IPC_CHANNELS` + `IPC_ARGS`
  + `handle(...)` in `main/ipc-handlers.ts`; the compiler and `test/electron/ipc.test.ts` point out what is missing. Never call `ipcMain.handle` directly.
  `contract.ts` and `views.ts` import nothing but types (the renderer compiles them too; `tsconfig.renderer.json` has `rootDir: src/electron`).

## Windows

x64, installed ([release.md](release.md#windows-installer)) or run from source. What differs from macOS, and where:
- **Executable**: `scripts/make-bundle-windows.mjs` (called by `run-app.mjs`) makes `vendor/<Name>/<Name>.exe`: Electron's files as hard links, the .exe with
  our icon and version text (resedit). The taskbar, Task Manager, the volume mixer and Windows' microphone list read the name and icon from there. If it
  fails, plain Electron opens with a warning. It also registers `APP_USER_MODEL_ID` under HKCU: without that Windows drops the notifications of a
  program that is not installed (the installer registers its own id). The icon is `assets/icon.ico`, made from `icon.png` by `scripts/make-ico.mjs` (run it when the icon changes).
- **Taskbar icon**: Windows takes it from the Start menu shortcut that carries the window's app id, before the window's own icon. Electron makes that shortcut at the
  first notification, named after the executable; plain `electron.exe` leaves an `Electron.lnk` with our id. `main/stale-shortcut.ts` removes it at startup.
- **About**: `app.setAboutPanelOptions` on every system; unset, it shows Electron's version when run from source.
- **Window**: the system's title bar. `data-titlebar="system"` on the page takes away the room for the macOS window buttons (`app.css`); the theme chosen in
  Settings goes to `nativeTheme` (`setTheme`), so that the title bar follows it. `setAppDetails`: pinned to the taskbar, it opens this app.
- **Keys**: `cmdKey` (`state.ts`) = ⌘ or Ctrl; Back is ⌘[ or Alt+←. **Tray**: a click opens the app, the menu is on the right button.
- **Child processes**: always `windowsHide: true`, or whisper-server, llama-server… each open a black console window.
- **Files**: `replaceFile` (`adapters/storage/replace.ts`) instead of `fs.renameSync` over an existing file: an antivirus or indexer holding it makes the
  rename fail for a moment.
- **Permissions**: the microphone has one switch for all desktop apps and Windows never asks, so anything but "denied" counts as allowed. Loopback needs none; it
  fails without an output device.
- **Audio files**: `tools/audio-convert` (C++, `vendor/audio-convert.exe`, built by `npm run app`) stands in for macOS `afconvert`, with the codecs of Windows
  (Media Foundation): m4a, mp3, wav, flac… → WAV, and WAV → AAC .m4a. Called by `adapters/audio/media-foundation.ts`. It does not change the sample rate:
  `adapters/audio/resample.ts` brings decoded files to 16 kHz (measured on M1: 17 minutes at 48 kHz in 2 s, 65 dB from `afconvert`'s result), and an export is
  mixed at 48 kHz because the encoder takes 44.1 and 48 kHz only, from 96 kbps up. .opus/.ogg never go through it. Windows editions "N" need the Media Feature Pack.
  On macOS the code around it is tested with a stand-in script (`test/adapters/media-foundation.test.ts`).

## UI language

- `src/core/i18n/` UI language (**UI only**; the meeting language and the summary language are separate settings, LLM
  prompts stay Vietnamese). **English by default, English keys**. gettext style: the English string in
  code **is the key** (`t("New recording")` in main, `tr(...)` in the renderer because `t` is a common local variable name in app.ts);
  `vi.json` = key → Vietnamese (every key), `en.json` only holds singular/plural forms (key = the `other` form, `{one, other}` by `n`).
  `{name}` for interpolation. A missing translation shows English. Settings → Preferences → "Interface language" (`ui.language`: `en` default /
  `vi` / `system` = the system's first language) → main rebuilds the menu and reloads the window (back to Settings). Preload fetches the dictionary
  synchronously (`i18n:get`), the renderer translates the static text of `app.html` itself (`translateStatic`). A main module that never calls `setLang` (CLI,
  tests) is English: tests compare errors against English text. **New UI text is written in English, goes through `t`/`tr` with
  a string-literal key, and gets a Vietnamese entry in `vi.json`**; `test/core/i18n.test.ts` FAILS on a missing entry, a placeholder mismatch, or a
  leftover key. **Text about one system**: say "this computer", not "this Mac". Text that needs a word of macOS (⌘N, menu bar, System Settings, Trash) keeps
  it in the key and has its Windows wording in `en.windows.json` / `vi.windows.json`, laid over the dictionaries there (`dictsFor`); the test fails on
  a macOS word that would show on Windows. The default title of an unnamed meeting (`defaultTitle`, display only, not saved) follows the UI language. Not translated: content (summaries, transcripts, speaker labels in note.json), regexes
  matching Vietnamese content ("Việc cần làm" (action items heading), "Tôi" (Me) in action items, the pipeline's "tai nghe" (headphones) warning).
  CLI/pipeline errors and warnings (`RamError`, `SlowLlmError`, API errors, warnings in note.json, the "no LLM" reason, Soniox status
  while recording) also follow the UI language: the app passes `<PREFIX>_UI_LANG` to every child process (`AiSettingsService.childEnv`, `plainEnv` in main.ts),
  `cli/index.ts` calls `setLang`; run from a terminal it is English. Text already written to disk (errors in session.json, warnings in
  note.json) keeps the language of that run: the renderer detects the headphones warning with `/tai nghe|headphones/` (echo removed: `layers.echo`, not the text). Backend modules import
  `t as tr` (pipeline/runner.ts has a timing function named `t`); the test picks this name up from the import line. Not translated: LLM prompts (summarize,
  refine, term-hints, layer 1 sentence), log lines (gomnote-lab reads them; progress for the app goes through a separate event channel, see `src/core/pipeline-events.ts`), the label of an unnamed voice ("Người mới N" / "Speaker N", in the language of the notes), the line "_Chưa có tóm tắt…_" (No summary yet…) in
  the .md (meetings.ts looks for exactly this text). The "already in tag" error is compared via `TermExistsError`, not by text.

## Folders and new recordings

**Folder** = department/team,
at most 1 per meeting (`session.json.folder` = id; none = "Unfiled"), one level, no nesting. `folders.json` in app
support (`domain/folders/folders.ts`: id, name, **default group** (field `tags`)). Deleting a folder only moves its meetings back to "Unfiled".
While recording, folder/term changes go through `RecordingSession` (it owns session.json); the live worker re-reads `terms` (and the glossary/
lexicon mtime) at most once per 2 s (`pipeline/live/terms.ts`): later chunks use the new prompt sentence, and layer 3 on the text sent to the app follows too; Soniox real-time
only changes context on the next stream it opens (context off by default). Already-recognized parts keep the old prompt; after the meeting layers 3/4 + summary use
`terms` as of then. .md files still share 1 folder on disk (not split by app folder).

**New recording**: the button, ⌘N and the tray start
recording **immediately** (`startNew` in the renderer): folder = the folder open in the sidebar, terms = empty (the app adds them while recording, [terms.md](terms.md));
terms are not carried over from the previous meeting, because there is no form to check them. The recording screen opens as soon as main has the meeting (`openStarted`), with "Opening the mic…" in the recorder's frame until the devices are open ([recorder.md](recorder.md#opening-the-devices)). Recording screen: date and
folder as pills under the title, the same as on a finished meeting (`metaOf`; without a folder only the "add to a folder" icon), and the **context** line at the top of the transcript (no input field; it shows the guess in use, click to open the options; closes after a pick): after ~4 minutes the LLM offers 1–3 options with scores,
the highest-scoring one is used right away and guessed again until minute 15 unless the user picks; "My notes" are read too; click another or "None of these" (IPC `chooseAbout`), the sentence sent to whisper shows below them
(details: [language-layers.md](language-layers.md); screenshot `GOMNOTE_SCREENSHOT_VIEW=live:context`). The recorder (`#recBar`) is a frame of fixed size at the right end of the row under the title: time, one small level meter
for both sides (the louder one; a side that is not heard is told by the `no-mic` / `no-system-audio` warning), stop. "Terms heard", below the notes: chips for terms added automatically (× = not this) +
suggestions still asking ([terms.md](terms.md)). The headphones / tell-participants reminder is one line at the end of the left column, above the pinned row of the notes ([notes.md](notes.md#my-notes-line-by-line)).
Pressing stop (button, tray, detection popup) stops at once, no question asked. The page stays as it was: notes on the left, the transcript so far on the right
(`app/live-transcript.ts` reads it back from `live.jsonl`), and the recorder's frame (`.rec-slot`, same place and size) now holds the time and **Resume**, its red dot where the stop button was, with **Create notes** to the left (`stoppedBar`): nothing on the page moves when recording stops or goes on. The second click of a double-click on stop does not resume. "Create notes" takes the meeting's template without asking (named below the notes, `stoppedTemplate`, unless it is General); the arrow joined to it lists those that fit
(`createMenu`), and picking one makes the notes with it. Nothing starts by
itself ([recorder.md](recorder.md#stop-continue)). The tray offers the same two for the meeting stopped last (`AppState.stopped`); stopping from the tray or the popup opens the window at the meeting.

## Onboarding

- Onboarding on first app launch: `app/onboarding.ts` (pure, tested) + the `#onboard` layer in the
  renderer, 4 steps, short text: welcome + UI language → [the AI models](#the-ai-models-step) → **permissions** (Superwhisper-style list: "Allow" → green tick; **Continue stays locked
  until Microphone + System audio recording are granted**; Browser tabs/Automation optional, only when meeting detection is on, only asking about browsers
  that are open) + 1 line reminding about headphones / telling participants
  → name + meeting detection + 2 lines on how to record. Every choice goes through the Settings IPC (saved immediately). Who sees it: `app-state.json.onboarding`
  ("pending" until finished/skipped, then "done"); with no value yet it is "pending" only when **there was no config.json before this launch and there are no
  meetings yet** (existing users don't get it unexpectedly). Test mode never shows it unless forced (`<PREFIX>_ONBOARDING=1` / screenshot
  `onboarding:N`). Changing the language in step 1 reloads the window; the current step is kept in sessionStorage. `<PREFIX>_HOME_DIR` without test
  mode also moves `userData` to `<HOME_DIR>/electron` (separate single-instance lock) so `scripts/first-run.sh` can run next to the real app.
  The "System audio recording" permission has **no public API**: the capture window opens loopback for ~0.7 s and closes it (`probeSystemAudio`, records
  nothing); track `ended` = no permission yet (same sign as the `no-system-audio` warning). The first attempt makes macOS ask; later attempts are silent,
  so the app checks by itself when the step opens / when the window regains focus if it has asked before (`app-state.json.systemAudioAsked` or there are
  meetings already). The "granted" branch is tested on a real machine; **the denied branch / first prompt are not tried yet** (needs `tccutil reset`).

### The AI models step

It asks before downloading gigabytes. Two cards, **Speech model** and **Text model**, with the names, icons and words of Settings → AI models, so it is clear what each does,
where it runs and what has to be downloaded. The app proposes what suits the computer (`modelsSetup`, `app/onboarding.ts`, pure, tested), so someone new only has to press the button.
Before the permissions, so the download runs while they are granted.

| Computer | Proposed | Button |
|---|---|---|
| Total memory ≥ 13 GiB (`LOCAL_LLM_RAM`; a 16 GB computer can report less) | both on this computer | Download 8.8 GB |
| Less memory | speech model on this computer; the text model card says which model does not fit and the free memory it needs (`ramNeed`, the figure in Settings), and lists Gomnote AI, Claude, Anthropic API, OpenAI API and "Decide later" (preselected: transcript, no summary) | Download 3.1 GB |
| Not enough disk space for either | says how much is missing | Check again |

- **Total memory, not free**: the proposal must not change with the apps that are open. The free memory is checked before each load ([RAM gate](models-ram.md#ram-gate)).
  **Not measured yet**: computers with 8 or 12 GB, whisper `large-v3` beside a call on 8 GB included. The chip is not looked at: no measurements to base it on.
- No smaller local text model for less memory: Qwen3.5-4B was tried and gets decisions and people wrong ([llm.md](llm.md#a-smaller-local-model-qwen35-4b-is-not-good-enough)).
- **Speech model**: Whisper on this computer on every computer; behind a link "Use Gomnote AI or Soniox instead". With one of them Whisper is not downloaded. The small
  models every recording needs (40 MB) are not asked about: when they are all that is missing the button is "Continue". With Soniox and no key the step says that the notes wait for it.
- **Gomnote AI can be chosen here without Pro**, for both models, unlike in Settings (a lock): someone who is about to get it would otherwise download gigabytes for nothing. An (i) beside
  it opens the shared Pro dialog, here without its sign-in and upgrade buttons: both come after the onboarding, in Settings → Profile. Once chosen, the card says so, and what happens until then: speech = recordings are kept and the notes wait, text =
  transcript without a summary. It is the state of an account whose Pro ended ([cloud-llm.md](cloud-llm.md#in-the-window)), and works by itself once Pro is there. Not in a build without
  a server; while the server has no speech model it can be chosen too, and the card says the notes wait.
- With enough memory the services stay behind a link in the text model card ("Use Gomnote AI, Claude or an API key instead"): choosing one downloads only the speech models. No key is asked for here; until
  it is connected in Settings, the [stand-in](models-ram.md#the-stand-in) rules apply.
- **"Later"**, and "Skip" before this step is answered: only those small models are downloaded (`app-state.json.modelsLater`). Recording works, the notes wait, and the home page and the
  waiting meeting show a bar with "Download".
- Nothing to ask (models here or on their way, an engine set by hand in config.json): the step says so and goes on.
- **No progress bar in onboarding** (only at the bottom of the sidebar). Details: [models-ram.md](models-ram.md) "Downloading needed models automatically".
- To see it as on another computer: `<PREFIX>_RAM_GB=8`, `<PREFIX>_FREE_GB=6` (free disk space).

## General settings
Settings → Preferences → "General" (`app/general.ts`: rules, `AppState.general`; `electron/main/presence.ts`: Dock and login item).

| Switch | Default | Kept in |
|---|---|---|
| Start at login | off | the system (`app.setLoginItemSettings`), never config.json: the user can change it there too, so it is read again when a window gets the focus |
| Download updates automatically | on | `update.install` |
| Restart automatically to install updates | off | `update.restart`, see [Self-update](#self-update-macos) |
| Show in Dock, Show in menu bar | on | `ui.dock`, `ui.menuBar` |

- **Installed app only**: the first three. From source the system would open plain Electron, and there is nothing to replace. The switches stay visible, disabled, with the reason.
- **Windows** has only "Start at login": there is no self-update, and the taskbar's own settings hide tray icons. The login entry carries `--opened-at-login`; the uninstaller removes it.
- **Opened at login, the window stays closed** (only the icon shows), except for the onboarding. The same after an update restart when the window was closed (`app-state.json.startHidden`, valid for 10 minutes).
- **One of Dock and menu bar must stay**: with neither, a closed window leaves no way back and a recording no sign of itself. Both off in config.json counts as both on.
- Electron ignores `dock.hide()` within a second of the last change, so `showInDock` checks again after 1.2 s. macOS puts the app behind the others when its icon comes or goes: the window is
  brought back to the front. Without a Dock icon there is no menu bar of the app either.
- **Not tried yet**: a real login (macOS and Windows), the "blocked" state after the user turns the item off in System Settings.

## Update notice
Every copy tells the user about a new version; the installed app on macOS also [installs it](#self-update-macos).
- Source: `https://notes.<APP.domain>/v1/latest.json` (`UPDATE_URL`, `core/app.ts`), answered by `gomnote-cloud` from `src/release.ts` there, not the
  GitHub Releases API (limit of 60 requests/hour/IP without a token, forces the repo to be public). Format:
  `{"version":"0.2.0","url":"https://gomnote.app/download","notes":"","platforms":{"darwin-arm64":{"version":"0.3.0","notes":"…","file":{"url":"https://….zip","bytes":123,"sha256":"…"}},"win32-x64":{"version":"0.2.0"}}}`.
- **One version per platform**, so they can be released apart. The key is Node's `<process.platform>-<process.arch>` (`platformKey`): a new platform is a new entry on the server, no
  change in the app. Not listed = nothing released there = no notice. The app picks its own entry; the request does not say which platform it is.
- `version` and `notes` at the top are for 0.1.0, which reads nothing else and cannot tell platforms apart: the server puts the lowest version of all platforms there. Later builds read
  them only from a file without `platforms`.
- Fields:
  `version` x.y.z (leading "v" accepted), `url` **must be https**
  (main opens it with `shell.openExternal`, the link comes from the file, not from the renderer), `notes` optional, ≤ 500 characters. Unknown fields are ignored. A platform may have its own `url`, otherwise the common one.
  `file` (what a copy that can replace itself installs) optional, https only; missing or malformed = notice only.
  `https://<APP.domain>/latest.json`, which 0.1.0 asks, redirects there: keep that redirect (`_redirects` in `gomnote-web`).
  A malformed file = no notice. Parsing: `domain/update/release.ts`; fetching: `adapters/update/latest.ts`.
- The request carries only `User-Agent: Gomnote/<version>`, no cookies, no machine or user id, no account token when signed in.
- `app/update.ts`: checks 20 s after launch, then every 24 hours. Network errors are only logged. A newer version → `AppState.update` → a bar on the
  home page (Home, not inside a folder) + a line in the tray menu. "Later" (the × button) on a notice saves `app-state.json.updateSkipped`:
  that version is not shown again, later versions still are.
- Off: `"update": { "check": false }` in config.json; `"install": false` (Settings → Preferences) keeps the notice only. Isolated test runs (screenshot, selftest, audio-mock) never check,
  unless `<PREFIX>_UPDATE_URL` is set (checks right at launch, to screenshot the banner), and never install.

### Self-update (macOS)
- Flow: we download the `.zip` in the background (`adapters/update/download.ts`, resumable, SHA-256 checked, the same downloader as the models) into
  `<app home>/update/` → hand it to Electron's `autoUpdater` (Squirrel.Mac) through a local `feed.json` with `file://` addresses (`electron/main/self-update.ts`)
  → "ready" bar with "Restart now" → installed when the app quits, restart or not. No dependency added.
- Why not let Squirrel download: it cannot pause. Ours stops when a recording starts (the call keeps the bandwidth) and resumes after.
- **Never cuts off work**: "Restart now" is disabled, and refused in main, while recording, making notes, or with meetings in the queue.
- **"Restart automatically"** (off by default): once a version is ready, a 30 s countdown, then the restart. A bar on every page has the seconds, "Restart now" and "Cancel"; when the
  window is not in front, a silent notification too. It waits, and starts over, for all of the above plus a detected meeting that is not recorded, the onboarding, and the cursor in "My notes".
  Cancel = "Later": not again in this run, installed on quit. Tested with a fake clock (`test/app/update.test.ts`), not yet with a real update.
- While it downloads nothing is shown. "Later" on a ready version hides the bar until the next launch; it is installed on quit anyway.
- Authenticity: Squirrel refuses an app that does not meet the running app's designated requirement (bundle id + team, [release.md](release.md)), so a
  compromised server or download page cannot push another app. `ElectronSquirrelPreventDowngrades` in Info.plist: nor an older version.
- Only an installed copy that may write its own `.app` and the folder it is in. From source, opened inside the .dmg, or without write access: notice only.
- Any failure falls back to the notice with its download link; the next daily check tries again. Prepared in 3 launches and still the old version
  (`app-state.json.updateTried`): notice only for that version.
- Tried on an M1 Pro with the packaged app and a fake 0.2.0 (ad-hoc, with a designated requirement made of the bundle id): restart now (10 s from the click to the new
  window), install on quit without reopening, a file with another signature refused → notice. Such a test needs `ShipIt` signed without the hardened runtime: ad-hoc has
  no Team ID, so library validation keeps it from loading its frameworks, and launchd restarts it for ever (`launchctl remove <bundle id>.ShipIt`; its log is in
  `~/Library/Caches/<bundle id>.ShipIt/`).
- Tried between two notarized builds (0.1.0 → 0.2.0), downloaded from GitHub: installed, and macOS did not ask for the permissions again.
- Windows: notice only. Needs a signing certificate first, to know that a downloaded setup is ours.

### main's stdout can break
On macOS, `scripts/run-app.sh` hands the tty of the terminal running it to `open` (`--stdout`/`--stderr`). When that terminal closes (or VS Code closes
the terminal), every later write throws `EIO`. Unhandled, `console.log` in main's `log()` crashes the app ("A JavaScript error occurred
in the main process", seen when pressing "Recreate notes"). `main/stdio.ts` `ignoreBrokenStdio()` (called at the top of `main.ts`): on an
EIO/EPIPE/ENXIO/EBADF write error, that stream is dropped for good instead of throwing into the app. Pipeline logs are still in `pipeline.log` in the recording folder.
