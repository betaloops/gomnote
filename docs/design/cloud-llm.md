# Gomnote AI: our own models, for Pro

Speech recognition, proofreading (layer 4) and summaries without an API key: the app asks our server, the server asks an outside AI service
with our keys. A Pro feature (`llm`, one feature for both); everything all Pro features share is in [pro.md](pro.md). The other engines and providers stay free
([ADR 0014](../decisions/0014-pro-server-side.md)).

**Built** on both sides. Tried with a real service (OpenRouter) on a short meeting: the Max versions, speech and text. **Not tried yet:** the Fast versions, the other services, a long meeting; so far only with fakes of
them (`npm run dev:fake` in `gomnote-cloud`).
**Not measured yet:** how well the two speech versions hear, against whisper on the device or each other.

## Versions, not models

The user picks a version of ours. Which model does the work is chosen on the server's admin page and can change any day, without an app release.

| Id | Speech | Text |
|---|---|---|
| `max` (default, recommended) | Gomnote Voice Max | Gomnote Max |
| `fast` | Gomnote Voice Fast | Gomnote Fast |

- **Neither the app, the server's answers nor this repo name the model or the company**, errors and the label in the note included. The app says "outside AI services" and links to
  `gomnote.app/privacy`, which has to list every company that gets meeting content; which one is behind which version is in the README of `gomnote-cloud`. So: a new company goes on that page **before** a version is switched to it.
- The names come from the server (`name` in its `src/llm/tiers.ts`). `ownModelName` (`core/cloud.ts`) has the same ones for when the app has not asked yet: change both.
  The ids are saved in config.json and never change.
- A `claude-…` or `gpt-…` id in `llm.cloud.model` is dropped when the config is read (`CONFIG_FIXES`), which leaves `max`.

## What leaves the device

| | |
|---|---|
| Sent, while chosen as the text model | what any cloud LLM gets: transcript with speaker names, "My notes", terms, meeting context, "About you and your work", and our prompts |
| Sent, while chosen as the speech model | the audio of the meeting in pieces of about 30 s, during the recording too, the meeting language, and the prompt sentence with its terms (layer 1) |
| Never sent | saved voices, API keys; audio, unless it is the speech model |
| Our server can read | all of it: it has to pass it on, so this is **not** end-to-end encrypted, unlike [sync](sync.md) |
| Our server keeps | no text and no audio: they are in memory for the length of the request, never in the database, R2 or the log |
| Our server keeps numbers | per request: account, time, model, tokens or seconds of audio, cost, how it ended, the service's error type. 400 days, or until the account is deleted. Also what the account used this month and today, and its limit if it has one of its own |
| The outside service | gets the content and our key, not who the user is; it keeps it as its API terms say. Where a service lets us ask it not to store the content, or delete it right after, the server does |

"Privacy" in both READMEs says the same. `gomnote.app/privacy` has to say it, audio included, before the server part goes live.

## Client

| Layer | File | Role |
|---|---|---|
| core | `core/cloud.ts`, `core/schema/cloud.ts` | `llmModels`, `completeLlm`, `speechModels`, `transcribe`; the lines of an answer (`llmLineSchema`), a transcribed piece (`speechSchema`) |
| adapters | `adapters/llm/cloud/cloud.ts` | `CloudLlmProvider`, an `LLMProvider` like the others: asks the relay, retries, checks JSON against the schema |
| adapters | `adapters/asr/hosted/hosted.ts` | `HostedEngine`, an `AsrEngine` like the others: one VAD chunk per request to the relay |
| adapters | `adapters/cloud/failure.ts` | what an error code means, for both: worth another try or not, and the words for the user |
| adapters | `adapters/cloud/llm-relay.ts` | the relay: a listener on 127.0.0.1, for text and `/transcribe` |
| app | `app/cloud-llm.ts` | `CloudLlm`: may the account use it, which versions, when the relay is up |

Config: `llm.provider: "cloud"`, `llm.cloud`; `asr.engine: "hosted"`, `asr.hosted` (each `model`, `timeoutMs`).

- **The relay.** Notes, and the transcript while recording, are made by a CLI child process, and the account's token never goes to a child. So the app listens on 127.0.0.1 (random port,
  random 256-bit path), hands the address to its children in `GOMNOTE_LLM_RELAY`, and adds the token itself. Whoever has the address can use
  the account's Gomnote AI while the app runs, nothing else of the account. It is up only while the feature is `available`. Claude Code runs without the variable.
- **`auto` never picks it**, and the CLI alone cannot use it: without the relay the reason is "needs an account with Pro", and the transcript survives.
- **Label** in the note: `gomnote:max` for the text, `hosted:max` for the speech model, so "Summarize again" tells this version from one made with the user's own key.
- **Retries**: 3 attempts for "busy", 429 and 5xx, 4 for speech. Never for a request that would fail again (no Pro, signed out, too long, model gone).
- The server writes a line every 10 s while the model works. 60 s of silence = the connection is gone.
- Layer 4 on and the summary in one pass, as with the API models.
- **Speech** is near-live like whisper, one chunk at a time; no real-time text, unlike the user's own Soniox key. The first answer says whether the same audio always gives the same text
  (`repeatable`); then chunks that look wrong are not sent again (pitfalls #3 and #4). Layer 3 runs as always.
- The app always sends the prompt sentence; whether the model behind a version gets it is up to the server. Today Voice Fast uses it, Voice Max does not.

### In the window

Settings → AI models lists it first for both the Speech model and the Text model, as "Gomnote AI"; its versions are in the dropdown beside it. The server
says which versions there are, the default first; the app asks again after an hour and keeps the last list while offline.

| State | What the user sees |
|---|---|
| no server in this build | not in the menu |
| `locked` | in the menu with a lock; a click opens the shared dialog and changes nothing |
| `expired` | the same with "Renew" |
| Pro ends, or the user signs out, while it is chosen | the choice stays (it works again after renewing). Text: the next notes have a transcript, no summary, and say why. Speech: the [stand-in](models-ram.md#the-stand-in), whisper on this computer, because without a transcript there is nothing |
| a [limit](#limits) for the month or the day is reached | text: transcript, no summary, and the note says which limit it is. Speech: no notes yet; the message says so and to choose a speech model on this computer. The recording is kept |
| the server has no speech recognition (no key for the company behind it) | can be chosen all the same: the stand-in works, or the notes wait when there is no whisper either, and the page says so. The app asks again every 10 minutes and takes over by itself |
| the server no longer offers the chosen version | said on the page. Text: also in the note, never replaced by another on its own. Speech: the stand-in |

The onboarding is the exception: there it can be chosen before Pro ([app.md](app.md#the-ai-models-step)).

Elsewhere `AiSettingsService` refuses the choice too when the account may not use it; what counts is the server, which checks every request.

## Server

`src/llm/` and `src/speech/` in `gomnote-cloud`. Every endpoint starts with `requireFeature("llm")`. **Deploy the server before releasing an app that needs it**: an app with versions
asks for `max`, which an older server does not know. The server takes only the ids of versions: an app from before them, which sends the id of a model, gets `model_unavailable`.

- `GET /v1/llm/models`, `GET /v1/speech/models` → the versions (`id`, `name`) that can be used now: the company behind them has a key.
- `POST /v1/speech/transcribe`, a form with `file` (WAV, 16 kHz, mono, 16 bits, at most 120 s), `model`, `language`, optionally `prompt` and `temperature` →
  `{segments: [{start, end, text, words?, …}], repeatable}`.
- `POST /v1/llm/complete`, `{model, system, user, effort, schema?}`. The app says what it wants, not how to ask a provider: nobody can reach tools or other paid extras
  with our key. `effort` above `high` is lowered to `high`, the most the app asks for by default. At most 600,000 characters of prompt, 15 minutes, 64,000 output tokens.
- The answer starts at once, as JSON lines: `{"t":"wait"}` now and then, and last `{"t":"done", text, stop, model}` or
  `{"t":"error", code, message, retry}`. The app ignores a `t` it does not know. No last line = it broke off.

| Code | Meaning |
|---|---|
| `feature_required` (403) | no Pro, or it ended |
| `model_unavailable` (404) | not offered, or its provider has no key |
| `too_large` (413) | prompt too long |
| `rate_limited` (429) | too many requests in a minute (60 for text, 300 for speech, per workspace), more than 5 calls of a kind at once, or too many at once this close to a limit |
| `quota_exceeded` (429) | the account used up its amount for this month |
| `daily_quota_exceeded` (429) | the account used up its amount for today |
| `llm_paused` (503) | all accounts together used up the amount for this month |
| `llm_busy` (in the stream) | the provider is busy or cannot be reached; `retry: true` |
| `llm_unavailable` (in the stream) | our account there: bad key, no credit, region, and no backup that works; retrying does not help |
| `llm_rejected`, `llm_timeout` (in the stream) | the provider refused the request; it took too long |
| `speech_busy` (503), `speech_unavailable` (503), `speech_rejected` (422) | the same three for speech; only `speech_busy` is worth another try |

- **The model behind each version**: chosen on the admin page "Model AI", table `llm_tiers`; without a row there, the default in `src/llm/tiers.ts`.
- **Backup**: a version can have a second model, always of another company. It does the work within the same call when the first company turns us away: our money there is
  used up, a bad or missing key, the model gone. Not when it is only busy (the app tries again), nor once something was written (nobody pays twice). The first company is asked again on the next call. The app is not told;
  the admin page says so for 24 hours.
- **Keys**: entered on the same page, checked with the provider first, stored encrypted; the page shows only the last characters.
- **Usage**: a row is written before the provider is asked and completed at the end with the tokens the provider counted (speech: the seconds of audio), so a call that dies halfway is still there
  (marked as an estimate). The admin pages show cost per day, model and user. Prices are a table in the server's code, with a date.
- <a id="limits"></a>**Limits per month** (calendar month, Vietnam time), in dollars, set on the admin pages: one for each account, which an account can have its own
  instead of, and one for all accounts together. Speech and text count towards the same limits. None is set at first. They are checked in the same statement that writes the row of a call, so requests sent at the same moment cannot
  slip through. A request may start while something is left, so an account can end over its limit by one request. Several at once: those
  under way count as if they gave the longest answer. The app does not retry the limit errors, and does not show how much is left.
- **Limit per day**, for each account: 25% of its limit for the month, so a script or a stolen token cannot use up the month in minutes. Without a limit for the
  month there is none. Calls under way are not counted as if they gave the longest answer here, or a long summary would stop the speech recognition of an account with a small limit.
- **Calls at once**, for each account: 5 for text and 5 for speech, whatever the limits. The app sends one after the other, so this leaves room for several computers.
- **Calls without the app**: whoever has Pro can take their token and call the server themselves. Nothing in an open-source app can prevent that, so no secret or signature
  is built in. What keeps it from paying off is the limits above and how little can be chosen: a version, not a model; no tools; effort `high` at most.
- **Region**: the Worker is placed in Singapore. Requests from Vietnam often enter Cloudflare in Hong Kong, where neither provider answers.
