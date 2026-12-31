# Models and RAM

Model registry, RAM gate, why Metal only.

Design notes: how this part works and why.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Registry

- `src/adapters/models/registry.ts` — model URL + SHA-256 + **license whitelist**. No models are shipped.

## The AI models screen (Settings → AI models)

`renderer/app/ai-models.ts` (the page, its menus), `renderer/app/ai-connect.ts` (keys, Claude Code), `renderer/app/ai-custom.ts` (Custom). One page, one block per task:
**Speech model** and **Text model**. The names are general on purpose (more than proofreading and summaries can use the text model later) and stay
English in the Vietnamese window. Each block has two dropdowns, the service and its model, and one line about the model: what it is good at, then its price or memory.

- **Speech model**: the meeting language is at the right of the title (`asr.language`, [ADR 0004](../decisions/0004-language-vi-hard.md)). It only moves the
  "Recommended" mark (`speechModels`, `src/app/model-picks.ts`: `vi` Large v3, `en` Turbo; `en` follows what OpenAI publishes, **not measured yet**) and never
  changes the chosen model. Services: Gomnote AI ([cloud-llm.md](cloud-llm.md#in-the-window)), Whisper, Soniox, Custom.
- **Text model**: the summary language is at the right of the title ([language-layers.md](language-layers.md#summary-language)). Services: Gomnote AI first ([cloud-llm.md](cloud-llm.md#in-the-window)), Qwen, Claude, Anthropic API, OpenAI API. Its model menu also has "Enter another name…"
  for the last three, and a custom model from config.json while it is in use.
- **The letter before a service** says whether it can be used right now: green = yes, grey outline = something is missing (key, Claude Code, base URL or model, Pro, the download). Also in words, as its tooltip and for
  screen readers. A saved key counts as usable: it was checked when it was saved, not each time the menu opens.
- **Custom** is the last service of both tasks. Choosing it opens a card with two fields, base URL and API key; once connected, the service menu shows the host below "Custom" ("openrouter.ai"), and the card
  where the text goes, that we have not tested its models, "Change" and "Remove". Its model menu has a search field: the models used before, then all the service lists (hundreds at OpenRouter), and any other name as typed. It opens by itself while no model is chosen
  ([llm.md](llm.md#custom-a-service-by-its-base-url)). No price estimate. The onboarding does not offer it.
  Each task has its own card, also when both use the same service: what is sent differs (audio, or text). The card then says "Shared with the text model".
- The page only states what we know. No accuracy of Soniox or Gomnote AI against whisper: not measured.
- **Choosing takes effect at once and never asks for a key.** The key can come later; what runs until then is the [stand-in](#the-stand-in).
- **Service cards**: only for the services that are connected and the one in use, never a list of all. Open by itself when it still has to be
  connected, else one line with its state. An amber dot on "AI models" in the settings menu says the same (`needsConnecting`).
- **Keys**: "Paste" reads the clipboard in the main process (`pasteKey`). The key is checked with the service first and saved only if it works
  (`AiSettingsService.connectKey`): a wrong key never replaces a good one, and a key cannot be added offline. Removing the key keeps the choice.
- **Claude and Anthropic API are two services**, although the same company and the same models: one is the user's Claude plan through the Claude Code on this
  computer (`claude-code`), the other an API key billed by use (`anthropic`). So the choice says how it is paid. Claude has nothing to connect: its card shows
  only while it is chosen, says whether Claude Code was found, and how to install it. Whether it is signed in is not checked. Neither ever takes over from the other.
- **Models on this computer**: the downloaded models with size and delete, disk space, the models folder. The required ones (VAD, CAM++, DTLN-aec) download
  unseen and only show when that failed, named by what they do.

### The stand-in

A service that is chosen but not connected (no key, Claude Code not found, Custom without address or model) is replaced by the local model until it is: `AiSettingsService.standIn()`.
- config.json keeps the choice. `running()` is the config with the stand-in, for what the app process runs itself; CLI children read config.json, so they get
  `cliFlags()` (`--engine whisper-local`, `--llm local`).
- The page says which local model is used meanwhile. That model is **never downloaded by itself**: the user chose a cloud service. When it is missing, the page offers
  the download, recording works as usual, and the notes wait (`queueWait` in `electron/main.ts`) until the service is connected or the model is here.
- Gomnote AI without Pro: only as the speech model. As the text model it has no stand-in: those notes have no summary and say why ([cloud-llm.md](cloud-llm.md#in-the-window)).

### Cost estimate

`src/app/model-prices.ts`: USD per hour of meeting, shown for each API model and Soniox. Local models: "Free".
- **Prices** are typed in by hand from the providers' pages (URLs in the file), all read on the same day (`PRICES_AS_OF`, shown under the table). The app does not
  fetch prices. A model not in the table, or an OpenAI `baseUrl` that is not OpenAI's, shows "Pay per use" and no number.
- **Input: 80k tokens per hour.** The prompts of the real pipeline functions on 9 recorded meetings (17–82 minutes) add up to 149–206k characters per hour,
  typically about 165k: layer 4 about 80k, the summary about 65k, term suggestions about 18k. Qwen counts 0.35 tokens per character; 0.5 is used because Claude's tokenizer
  gives more tokens for the same text (not measured on Vietnamese).
- **Output: 20k tokens per hour, an assumption, not measured**: about 12 layer-4 windows, one summary at effort `high`, one term call, thinking included. It is
  half or more of the estimate. To replace it: log the `usage` the APIs return, then average over real meetings.
- Same token counts for every model, although models think for different lengths. Not counted: the context guess while recording (one short call), "Summarize again".
- Results are rounded to $0.05 (cents below $0.10). No prompt reaches the long-prompt price tiers: the summary of a 1-hour meeting is about 33k tokens.
- **Soniox**: real-time bills the time each stream is open ([near-live.md](near-live.md)), "them" for the whole meeting and "me" only while the user speaks → from 1 to 2 ×
  $0.12. Async: $0.10, billed on the speech of both tracks together (43 minutes in a 51-minute meeting).

Behind it:
- The registry has `name` (display name, not translated), `recommended`, `legacy` (a replaced model: shown with the label "Old version"; none at the moment),
  `required` (Silero VAD, CAM++, DTLN-aec: no delete button). Config stores the **id**; `modelName()` for the UI, `modelLabel()` unchanged
  (logs, engine label in note.json, read by the lab).
- `pullModel` (shared by CLI and app): SHA-256 computed **during download** (no rereading several GB), resumes `.part` with HTTP
  `Range` (if the server ignores Range, it downloads again from the start), `AbortSignal` (cancel keeps `.part`), checks disk space first
  (if short, reports exact numbers, keeps 500 MB spare). The file only gets its real name after the SHA matches, so "file exists" = "usable".
- `src/app/models.ts` (`ModelManager`): downloads in the main process, **one model at a time**, the rest queued; progress pushed via the
  `models` event at most 4 times per second, the renderer only patches `<progress>` (no page rebuild; CSP blocks `style=""`).
- Deletion is **blocked** when the model is currently chosen (choose another model first), loaded by a running job
  (`run/model.lock` records the file name), or is a required component. Deleted for good, not to the Trash (the point is to free space).
- Choosing a model (`select`): `asr.model` / `llm.local.model` in config.json, applies from the next recording / notes. One that is not on this computer is
  downloaded. While what is in use works, it stays in use and the new one is only **wanted** (`app-state.json.modelsWanted`, kept across launches); it takes over
  when the download is done. Nothing in use works → it becomes the choice at once. Choosing something else meanwhile drops it (`forget`).
- Files in the models folder that are not in the registry (custom models): not listed; chosen via config.

## Downloading needed models automatically

Once the user agreed in the onboarding ([the AI models step](app.md#the-ai-models-step)), the app downloads the models it needs by itself (nobody has to run
`npm run cli -- models pull`), shows progress in several places, and doesn't block the user.
- **What, in which order** (`neededModels`, pure, tested): required components (VAD, CAM++, DTLN-aec, ~40 MB total) → the chosen whisper
  (if `asr.engine = whisper-local`) → local LLM (if `llm.provider = local`, or `auto` with no API key:
  `AiSettingsService.usesLocalLlm`). The transcript comes earliest; the LLM is only needed after the meeting. Custom models (paths) are not downloaded.
- **When** (`ModelManager.ensure`): "Download" in the onboarding (`begin`; downloads while permissions are granted); every app launch; when AI settings change (e.g. switching to the local LLM). Test mode (screenshot, selftest,
  audio-mock) **never** downloads on its own.
- **Put off** ("Later" or "Skip" in the onboarding: `postpone`, `app-state.json.modelsLater`) → `ensure` starts only the small ones, `AppState.modelsLater` has the size of the rest, and notes wait
  (`queueWait`). It ends with "Download" on the home page (`accept`), or with a model downloaded in Settings: the models every meeting needs come along, the local LLM only
  if it is the one asked for.
- **The small ones are silent** (`required`, 40 MB together): never asked about, not put off by "Later", no progress line, cannot be stopped. A network failure is retried unseen (a waiting
  meeting says what it waits for; it does not wait for DTLN-aec); any other failure shows in the sidebar and in Settings, and "Download" there brings only that one.
- **Without the local LLM** (a computer with little memory): it stays the chosen text model but counts as stopped by the user (`modelsHeld`). Notes then have a transcript and
  no summary, and say why: a missing local model is a reason (`resolveLlm`), not an error, because it is found out after the speech recognition.
- **User cancels** a model that is downloading/waiting → recorded in `app-state.json.modelsHeld`, not downloaded again automatically (even on later launches)
  until "Download" is clicked.
- **Paused while recording**: downloading several GB alongside Teams/Zoom makes the call stutter. `store` has `recording` → `pause`
  (cancels the request, keeps `.part`, the model goes back to the head of the queue), recording ends (including a failed start) → `resume` continues from `.part`.
- **Automatic retry when offline** (`retryableDownloadError`: fetch/undici network errors, HTTP 429/5xx; no retry for lack of
  disk space, SHA mismatch, 4xx): waits 5s → 15s → 30s → 60s (then 60s forever); any progress resets the count. `pullModel` throws
  `HttpError` to tell cases apart by status, not by message text (which is translated).
- **One progress line** (`summary()` → `AppState.download`): total bytes of the whole queue (including `.part`), %, the model downloading,
  ETA from the average speed over the last 15s (needs ≥ 3s of data), state downloading/paused/retrying/failed (failed =
  a needed model failed and can't be retried automatically, shown until the user deals with it). Main only pushes state when %/minutes left/state
  changes. Shown in: the profile button at the bottom of the sidebar (and "AI models" in the card it opens), a progress bar
  on the Dock icon (`setProgressBar`, paused/error by state), 1 line in the tray menu, a silent notification "Models
  ready" when done.
- **Missing models don't block use**: recording needs no model. Near-live without a recognition model → the worker doesn't run,
  `live.mode = off, reason = "models"`, the recording screen explains that the transcript comes later. The notes-creation queue **waits** for models of
  notes still in the download queue (`pendingNeeded` → `AppState.queueWait`, shown on the waiting meeting) and runs on its own once downloaded.
  A missing model that is not in the download queue (user cancelled, error) is not waited for: it runs and reports the missing model.

## RAM gate

- `src/adapters/models/ram.ts` RAM gate (machine-wide model lock + estimate).

## RAM: sequential, checked explicitly

**RAM: sequential, checked explicitly** (`adapters/models/ram.ts`). Before spawning whisper-server or llama-server,
`acquireModelRam` does 2 things:
- **Machine-wide model lock**: creates `app support/run/model.lock` with O_EXCL. If another model is already loaded (same or another process,
  e.g. the live worker and the queue), it refuses. If the pid is dead, the lock is taken over.
  The lock also holds the pid of the model server, so one left by a process that died is ended first (`reapModelServer`; only if that pid still runs the same program).
- **Compares need with free RAM**. Need: whisper = 1.25 × file (large-v3 ≈ 3.6 GiB; measured 3.47 GB at idle);
  LLM = file + KV (`kvBytesPerToken` × context) + 512 MB. Plus `ram.reserveMb` 512. Free RAM comes from
  `kern.memorystatus_level`, i.e. macOS's own measure (`memory_pressure`). The `vm_stat`
  free+inactive formula is stricter: it reports 3.7 GB while whisper still loads within 4s. It is only a fallback.
- If short, throws `RamError` with exact numbers (message localized through `t()`). No negotiation: the model doesn't shrink itself, and other models
  are not unloaded.
- The lock is released only after the model process has exited.

## No CoreML

**Metal only, no CoreML.** With Core ML (encoder on the Neural Engine) whisper-server needs **tens of minutes to be ready, also on later loads**
(ANECompilerService compiles the encoder; macOS's cache doesn't help much), against seconds with Metal. That alone rules it out, since near-live and the pipeline load whisper per meeting.
ASR speed with it is not measured.
- Metal is fast enough for near-live.
- There is no CoreML code (build, GPU flag, encoder model). Don't add it
  unless whisper.cpp/macOS change how loading works (no compiling for tens of minutes every time) **and** measurements show ASR
  ≥ 1.5× faster with a transcript that is no worse.
