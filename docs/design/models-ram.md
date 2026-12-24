# Models and RAM

Model registry, RAM gate, why Metal only.

Design notes: how this part works, why, and the measurements so far.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Registry

- `src/adapters/models/registry.ts` — model URL + SHA-256 + **license whitelist**. No models are shipped.

## The AI models screen (Settings → AI models)

`renderer/app/ai-models.ts`. One block per task, both built the same way: the best suited models side by side, "Show {n} more models" below with
only the models that are not in the comparison.
- **Speech recognition**: the meeting language is chosen first (`asr.language`, [ADR 0004](../decisions/0004-language-vi-hard.md)), then its three models are compared
  (`src/app/model-picks.ts`). `vi`: Large v3 (recommended), Turbo, Soniox. `en`: Turbo (recommended), Large v3, Soniox; the `en` order follows
  what OpenAI publishes, **not measured yet**. Changing the language never changes the chosen model.
- **Proofreading and summary**: the local model, then each API with its current model, Claude Code, and [Gomnote AI](cloud-llm.md#in-the-window) (Pro, else with a lock). Does not depend on the language.
- Rows only state what we know (where it runs, delay, terms, RAM, cost estimate). No accuracy row: Soniox vs. whisper is not measured.
- "Use" sets engine/provider and model at once. The local models in the comparison are deleted there too. A model in use that is none of the columns is
  named on the "Show more" line.
- The list has the rest: other API models, "Enter another name…", a custom model from config.json while it is in use.
- **A cloud model without a key** has "Use…": it opens a dialog (`key-dialog.ts`) that says what will be sent and billed, and which model stays in use
  without a key. The key is checked with the service first and saved only if it works (`AiSettingsService.connectKey`), then the model is switched. Cancel,
  Esc or a wrong key change nothing; a wrong key never replaces a good one. So a key cannot be added offline (a cloud model would not run anyway).
- **API keys**: always visible, one row per service with its state ("✓ …a1b2" / "No key yet"), check, replace, remove. Removing the key of the service in use
  switches back to the local model. At launch nothing is switched (an unreadable Keychain must not rewrite config.json): a chosen cloud model without a key shows a warning
  with both ways out.
- Wording: where a model runs is "On-device" / "Cloud" (vi: "Trên thiết bị" / "Đám mây") in labels; sentences say "this computer" / "trên máy".
- **Components and storage**: the required models (VAD, CAM++), disk space, the models folder.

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
  `required` (Silero VAD, CAM++: no delete button). Config stores the **id**; `modelName()` for the UI, `modelLabel()` unchanged
  (logs, engine label in note.json, read by the lab).
- `pullModel` (shared by CLI and app): SHA-256 computed **during download** (no rereading several GB), resumes `.part` with HTTP
  `Range` (if the server ignores Range, it downloads again from the start), `AbortSignal` (cancel keeps `.part`), checks disk space first
  (if short, reports exact numbers, keeps 500 MB spare). The file only gets its real name after the SHA matches, so "file exists" = "usable".
- `src/app/models.ts` (`ModelManager`): downloads in the main process, **one model at a time**, the rest queued; progress pushed via the
  `models` event at most 4 times per second, the renderer only patches `<progress>` (no page rebuild; CSP blocks `style=""`).
- Deletion is **blocked** when the model is currently chosen (choose another model first), loaded by a running job
  (`run/model.lock` records the file name), or is a required component. Deleted for good, not to the Trash (the point is to free space).
- Choosing a model: `asr.model` / `llm.local.model` in config.json, applies from the next recording / notes.
- Files in the models folder that are not in the registry (custom models): not listed; chosen via config.

## Downloading needed models automatically

After onboarding the default is local models, so the app downloads the models it needs by itself (the user doesn't have to run
`npm run cli -- models pull`), shows progress in several places, and doesn't block the user.
- **What, in which order** (`neededModels`, pure, tested): required components (VAD, CAM++, ~30 MB total) → the chosen whisper
  (if `asr.engine = whisper-local`) → local LLM (if `llm.provider = local`, or `auto` with no API key:
  `AiSettingsService.usesLocalLlm`). The transcript comes earliest; the LLM is only needed after the meeting. Custom models (paths) are not downloaded.
- **When** (`ModelManager.ensure`): clicking "Continue" at onboarding step 1 (downloads while permissions are granted); finishing/skipping
  onboarding; every app launch; when AI settings change (e.g. switching to the local LLM). Test mode (screenshot, selftest,
  audio-mock) **never** downloads on its own. The onboarding welcome step states the size up front (`OnboardingInfo.modelBytes`).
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
- **Compares need with free RAM**. Need: whisper = 1.25 × file (large-v3 ≈ 3.6 GiB; measured 3.47 GB at idle);
  LLM = file + KV (`kvBytesPerToken` × context) + 512 MB. Plus `ram.reserveMb` 512. Free RAM comes from
  `kern.memorystatus_level`, i.e. macOS's own measure (`memory_pressure`). The `vm_stat`
  free+inactive formula is stricter: it reports 3.7 GB while whisper still loads within 4s. It is only a fallback.
- If short, throws `RamError` with exact numbers (message localized through `t()`). No negotiation: the model doesn't shrink itself, and other models
  are not unloaded.
- The lock is released only after the model process has exited.

## No CoreML

**Metal only, no CoreML.** Measured on M1 16 GB, the 17-minute sample file (1004s, 823s of speech, 38 chunks),
large-v3, beam 5, DTW:
- Metal: ASR 169s (5.9× real time), model load 2.3 s.
- Core ML (encoder on the Neural Engine): whisper-server ready after **46 minutes on the first load, 20 minutes on later ones**
  (ANECompilerService compiles the encoder; macOS's cache doesn't help much). ASR speed not measured: the load
  alone rules it out, since near-live and the pipeline load whisper per meeting.
- Metal is already more than enough for near-live (a 25–30s chunk finishes in about 7s).
- There is no CoreML code (build, GPU flag, encoder model). Don't add it
  unless whisper.cpp/macOS change how loading works (no compiling for tens of minutes every time) **and** measurements show ASR
  ≥ 1.5× faster with a transcript that is no worse.
