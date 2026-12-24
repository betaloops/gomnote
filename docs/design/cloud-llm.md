# Gomnote AI: our own LLM, for Pro

Proofreading (layer 4) and summaries by Claude and GPT models without an API key: the app asks our server, the server asks Anthropic or OpenAI
with our keys. A Pro feature (`llm`); everything all Pro features share is in [pro.md](pro.md). The other providers stay free
([ADR 0014](../decisions/0014-pro-server-side.md)).

**Built** on both sides. **Not tried yet:** the real providers; so far only fakes of both (`npm run dev:fake` in `gomnote-cloud`).

## What leaves the device

| | |
|---|---|
| Sent, only while this provider is chosen | what any cloud LLM gets: transcript with speaker names, "My notes", terms, meeting context, "About you and your work", and our prompts |
| Never sent | recordings, voices, API keys |
| Our server can read | all of it: it has to pass the text on, so this is **not** end-to-end encrypted, unlike [sync](sync.md) |
| Our server keeps | nothing of the text: it is in memory for the length of the request, never in the database, R2 or the log |
| Our server keeps numbers | per request: account, time, model, tokens, cost, how it ended, the provider's error type. 400 days, or until the account is deleted. Also what the account used this month, and its limit if it has one of its own |
| Anthropic / OpenAI | get the text and our key, not who the user is; they keep it as their API terms say. OpenAI is asked not to store it (`store: false`) |

"Privacy" in both READMEs and `gomnote.app/privacy` say the same.

## Client

| Layer | File | Role |
|---|---|---|
| core | `core/cloud.ts`, `core/schema/cloud.ts` | `llmModels`, `completeLlm`; the lines of an answer (`llmLineSchema`) |
| adapters | `adapters/llm/cloud/cloud.ts` | `CloudLlmProvider`, an `LLMProvider` like the others: asks the relay, retries, checks JSON against the schema |
| adapters | `adapters/cloud/llm-relay.ts` | the relay: a listener on 127.0.0.1 |
| app | `app/cloud-llm.ts` | `CloudLlm`: may the account use it, which models, when the relay is up |

Config: `llm.provider: "cloud"`, `llm.cloud` (`model`, `timeoutMs`).

- **The relay.** Notes are made by a CLI child process, and the account's token never goes to a child. So the app listens on 127.0.0.1 (random port,
  random 256-bit path), hands the address to its children in `GOMNOTE_LLM_RELAY`, and adds the token itself. Whoever has the address can use
  the account's LLM while the app runs, nothing else of the account. It is up only while the feature is `available`. Claude Code runs without the variable.
- **`auto` never picks it**, and the CLI alone cannot use it: without the relay the reason is "needs an account with Pro", and the transcript survives.
- **Label** in the note: `gomnote:<model>`, so "Summarize again" tells this version from one made with the user's own key.
- **Retries**: 3 attempts for "busy", 429 and 5xx. Never for a request that would fail again (no Pro, signed out, too long, model gone).
- The server writes a line every 10 s while the model works. 60 s of silence = the connection is gone.
- Layer 4 on and the summary in one pass, as with the API models.

### In the window

Settings → AI models has one column for it, "Gomnote Pro", next to the local model, the APIs and Claude Code; its other models are in the list below. The server
says which models there are, the default first; the app asks again after an hour and keeps the last list while offline.

| State | What the user sees |
|---|---|
| no server in this build | no column |
| `locked` | the column with a lock; a click opens the shared dialog |
| `expired` | the same with "Renew" |
| Pro ends while it is chosen | the choice stays (it works again after renewing); the next notes have a transcript, no summary, and say why |
| a [limit for the month](#limits) is reached | the same: transcript, no summary, and the note says which limit it is |
| the server no longer offers the chosen model | said on the page and in the note; never replaced by another model on its own |

`AiSettingsService` refuses the choice too when the account may not use it; what counts is the server, which checks every request.

## Server

`src/llm/` in `gomnote-cloud`. Both endpoints start with `requireFeature("llm")`.

- `GET /v1/llm/models` → `{models: [{id, name, provider}]}`: only models whose provider has a key.
- `POST /v1/llm/complete`, `{model, system, user, effort, schema?}`. The app says what it wants, not how to ask a provider: nobody can reach tools or other paid extras
  with our key. At most 600,000 characters of prompt, 15 minutes, 64,000 output tokens.
- The answer starts at once, as JSON lines: `{"t":"wait"}` now and then, and last `{"t":"done", text, stop, model}` or
  `{"t":"error", code, message, retry}`. The app ignores a `t` it does not know. No last line = it broke off.

| Code | Meaning |
|---|---|
| `feature_required` (403) | no Pro, or it ended |
| `model_unavailable` (404) | not offered, or its provider has no key |
| `too_large` (413) | prompt too long |
| `rate_limited` (429) | too many requests in a minute (60 per workspace), or too many at once this close to a limit |
| `quota_exceeded` (429) | the account used up its amount for this month |
| `llm_paused` (503) | all accounts together used up the amount for this month |
| `llm_busy` (in the stream) | the provider is busy or cannot be reached; `retry: true` |
| `llm_unavailable` (in the stream) | our account there: bad key, no credit, region; retrying does not help |
| `llm_rejected`, `llm_timeout` (in the stream) | the provider refused the request; it took too long |

- **Keys**: entered on the admin page "Model AI", checked with the provider first, stored encrypted; the page shows only the last characters.
- **Usage**: a row is written before the provider is asked and completed at the end with the tokens the provider counted, so a call that dies halfway is still there
  (marked as an estimate). The admin pages show cost per day, model and user. Prices are a table in the server's code, with a date.
- <a id="limits"></a>**Limits per month** (calendar month, Vietnam time), in dollars, set on the admin pages: one for each account, which an account can have its own
  instead of, and one for all accounts together. None is set at first. They are checked in the same statement that writes the row of a call, so requests sent at the same moment cannot
  slip through. A request may start while something is left, so an account can end over its limit by one request. Several at once: those
  under way count as if they gave the longest answer. The app does not retry the two limit errors, and does not show how much is left.
- **Region**: the Worker is placed in Singapore. Requests from Vietnam often enter Cloudflare in Hong Kong, where neither provider answers.
