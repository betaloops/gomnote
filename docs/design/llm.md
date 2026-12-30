# LLM: refine and summary

Providers (Anthropic, OpenAI, local llama.cpp, Claude Code, Custom: a service by its base URL), summary prompt, quality measurements. Our own models for Pro: [cloud-llm.md](cloud-llm.md).

Design notes: how this area works, why, and the measurements we have.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Providers, prompts and measurements

- `src/adapters/llm/` interface `LLMProvider` (+ `start/stop` for the local model, `maxInputTokens/countTokens` for small contexts, `stages`: how the pipeline
  uses the provider (whether layer 4 runs, whether the summary has an outline pass); the pipeline asks `stages`, it does not compare provider names),
  `anthropic/`, `llama-local/` (child llama-server on 127.0.0.1, random port, OpenAI-compatible API, SSE streaming
  because without streaming fetch gives up after 300s; JSON via `response_format: json_schema` = grammar-constrained decoding;
  Qwen3 thinking off), `index.ts` (`resolveLlm`: the provider in use, or why there is none; loads nothing).
  Anthropic `json`: calls `messages.create` with the SDK's zod format and parses itself, **not** `messages.parse`:
  `parse` reads the text before we see `stop_reason`, so a refusal / truncation becomes a confusing "Failed to parse structured output"
  error. Parsing ourselves reports the right "refused" / "truncated" / "invalid JSON", as llama-local does. Tested through the real SDK against a fake server
  (`test/adapters/anthropic.test.ts`); llama-local has a fake `llama-server` (`test/fixtures/fake-llama-server.mjs`).
  RAM: Qwen3.5-9B Q4_K_M ~5.7 GB + KV 16k ~0.5 GB (hybrid 8 × (3 DeltaNet + 1 attention): only 8/32 layers have a KV cache,
  32 KiB/token vs. 144 KiB for Qwen3-8B → the RAM gate asks for 6.3 GiB at 16k, Qwen3-8B needs 7.4 GiB); loaded only after whisper has been
  unloaded, `finally` always stops it. GGUF from unsloth because Qwen does not publish a GGUF of this size.
  **Measurements marked "Qwen3-8B" below have not been re-measured with Qwen3.5-9B** (summary quality, whether layer 4 can be turned back on).
  `contextSize` **32768** (KV is cheap, so it still asks for only 7.3 GiB, less than Qwen3-8B's 7.9 GiB at 16k): a ~50-minute meeting fits in **one pass**,
  no splitting into parts and merging (`summarize.ts`; budget: see "Local model token budget" below). The split-into-parts measurements below are for the 16k context.
  Speed valve (`adapters/llm/llama-local/rate.ts`): a machine swapping heavily makes Qwen drop from ~20 to ~1 token/s and run into the 15-minute timeout.
  The valve stops early: generation < `llm.local.minTokPerSec` (3) over the last 60s (thinking tokens included), or no first token
  after 30s + prompt tokens / `minPromptTokPerSec` (20). The `SlowLlmError` error says plainly that the machine is overloaded; 0 = off.
  Summary longer than the context → notes per part, then merged (`summarize.ts`). Layer 4 returns only the passages it changed.
  Local: layer 4 is **off** by default (`llm.local.refine`; measured with Qwen3-8B: more wrong fixes than right ones). Thinking
  (`llm.local.thinking`, effort ≥ high) is **off** by default (see "Thinking off" below). The measurement
  "without thinking Qwen3-8B repeats timestamps and misses decisions; with thinking ~100s for a 17-minute meeting"
  is for Qwen3-8B with markdown output, and does not apply to Qwen3.5-9B + JSON schema. Results still vary between
  runs (T=0.6 with thinking on, 0.3 with it off).
  The summary prompt splits by topic; rule "the decision = what was said last"; inventing deadlines/people is forbidden.

  Structure (learned from Notion's summaries; these are JSON fields, see below): `title` → `session.json.autoTitle` (shown only when
  the user has not set a name; "Recreate notes" generates it again); `## Việc cần làm` as a checklist `- [ ] (<Name>) <task>` (if it is unclear
  who, drop the name, don't write "(không rõ)" ("unknown")); 2–5 sections grouped by logic, not by speaking order. No separate Summary/
  Decisions/Open questions sections. Proper names that are uncertain stay as in the transcript + "(?)": Notion "fixes" them confidently and gets them wrong.

  Short ("a summary should be short", keep all sections and "Action items"): topic sections of **one line per point**, split into two levels only when needed (`SECTIONS_SHORT`, field `details` of a point): 2–5
  points (max 7), ~25 words, reason and main number in the same line; points under one (~15 words) only for 2+ items of the same kind to look up or compare (prices, clauses, options, opposing opinions); prioritize decisions/problems/open items/key numbers, drop sentence-by-sentence play-by-play and minor
  numbers, don't repeat the sentence that assigns a task already in "Action items". The reader "grasps it in 1–2 minutes, looks up details in the transcript by timestamp"
  (writing "no need to listen to the recording again" makes the model copy almost everything). Measured with Sonnet 5.5, a 51-minute meeting (Sonnet's transcript,
  3 runs), no limit → with limit: topic bullets 103 (63 sub-bullets) → 28–30, total words 2719 → 1380–1575; in practice ~30 words/bullet, the model does not keep
  to 25. A 29-minute meeting: 33 → 22–26 bullets, 1246 → ~900 words. **The shortness limit must say explicitly that it does NOT apply to "Action
  items"**: without that the model trims the tasks too, F1 drops to 75–82 (recall 60–70%). Stated explicitly: F1 91/95/93 (no limit:
  97/92), recall 95–100%, but the task count goes 19 → 22–26 (a few extra plan-like items). Don't add
  "including small tasks (follow-ups, updates…)": measured, tasks went up to 22–25, precision 83–91%.

  **One line is the default; don't give a number of sub-points per point**: "each point 0 or 2–3 details" is read as a quota. Measured with Opus 5.5 through
  Claude Code (points + points under them, words in the sections; one run each, two for the rule in use):

  | Meeting | Flat, no second level | "0 or 2–3 details" | Split only when needed (in use) |
  |---|---|---|---|
  | 46 minutes | 23, 486 words | 15 + 16, 530; 8 of 15 points split | 18 + 2, 435 / 21 + 2, 456; 1 split |
  | 81 minutes | 29, 644 words | 21 + 32, 677; 16 of 21 split | 26 + 2, 662 / 28 + 5, 707; 1 and 2 split |

  What stays split: prices, the tiers of an offer, two contract clauses that contradict each other. Tasks 5/5 and 15/16 (flat: 5 and 15). The longest line is 26–38 words:
  the model joins facts with ";". Action items stay one line each. The pass for a missing topic (`TOPIC_SYSTEM`) stays flat: it writes 1–3 points.
  Qwen3.5-9B on the 17-minute sample, 12k context (no RAM for more), one run each: 6 + 13 points, all 6 split, 232 words → 14 + 2, 1 split, 299 words. Its points now
  say the conclusion, where "0 or 2–3 details" gave labels (a topic name) with the content below. Tasks 8 → 5, mostly by merging; one run each, so not a measured
  effect. **Not compared with the flat prompt on this model**, nor "Action items" scored.

  **"Don't repeat a task" is about the assignment, not about its dates, decisions and numbers**: those stay in the sections, also when a task mentions them. With only
  "leave out what is already in todos", one summary made in the app (the 81-minute meeting) had the dates of an event in the task "plan the event" and nowhere else, one of them lost. With the rule: the
  event has its own line in 3 of 3 runs (Opus 5.5; without it 1 of 3, the other two had it inside another line), 30–31 points, 679–788 words (without: 28–30, 734–758), 16–17 tasks (16–18).
  On the 46-minute meeting, 5 runs: 5 tasks in 4, 4 in one.
  Qwen3.5-9B, 17-minute sample, one run: 10 points, none split, 6 tasks; all groups present, the next meeting on the day finally agreed (Monday, not "tomorrow").
  Don't add "advice to others is not about the speaker" for a sentence that advises other people: right in 1 of 3 runs with it, 1 of 3 without. Who a piece of advice is for is
  still sometimes wrong.

  Tighten "Action items" by **deliverable** (without this rule: "too many, tasks split too finely"): a video feedback meeting,
  18 minutes, gpt-6.2-sol produced 27 tasks (one video split into 3–7 steps, the same task for 2 people as 2 lines, "send feedback" / "fix per
  feedback" as separate tasks). Rule: one item = one result that must be delivered; its steps/details are merged after ":"; several
  people working together → owner "A, B"; obvious accompanying steps, consequences and general direction are not tasks; usually 1–3 tasks/person;
  "don't drop a deliverable to keep it short" still stays. Same meeting: gpt-6.2-sol 27 → 8, Sonnet 5.5 → 9, no deliverable lost
  (small details like which file to use moved down to sections). **F1 not scored yet** with this rule on the lab's answer set: the answer key
  splits tasks more finely, so 1–1 pair recall will drop even if no task is missed. Long meetings (notes per part, local LLM only: the API
  runs in 1 pass): `combineMessage` says to merge VIỆC (task) lines with the same deliverable; `missingMarked` treats a VIỆC as already present when there is a todo within ±15s
  **or** a todo contains ≥ 2 of its 2-word phrases and ≥ 1/5 of its phrases (steps of a merged task carry other timestamps); missing VIỆC lines
  that duplicate each other under the same rule are added back only once. Not rerun yet on a real long meeting.
  **Reports are not tasks**: a weekly operations meeting (82 minutes, teams reporting in turn) still produced 54 tasks
  with the deliverable rule, 18 tasks with no assignee: weekly plans the teams described themselves and tasks
  the reporter said someone else was doing. Rule: only record tasks the meeting created (assigned, accepted when asked, decisions with
  someone to do them); reports/plans presented by the team itself with nothing assigned or decided → sections; chores for the meeting itself do not
  count; an owner may be a team name; a task with no clear assignee is kept only when it was clearly decided it must be done. Result: gpt-6.2-sol 54 → 15,
  Sonnet 5.5 → 14, both 0 tasks without an assignee; manual check: the dropped tasks were all reports.

  **Don't use specific people/topic names as examples in the prompt**: Qwen3-8B copies them verbatim (a person's name, "Campaign Tết").
  Local summary in 3 passes (`llm.local.outline`): (1) topic list `[a–b] name — keywords`, effort medium, ~50s;
  (2) minutes from transcript + list; (3) a topic with no `[hh:mm:ss]` timestamp of the minutes falling in its time range
  → written separately from that transcript stretch and merged in (`missingTopics`, by timestamp; by keyword was tried, wrong in both
  directions). If the outline has content (CHỐT/VIỆC, i.e. decision/task lines) then pass 2 copies the outline's mistakes and ignores the transcript → the outline is kept as a bare list.
  Measured on the 17-minute sample file: 1 pass 92s but lost one whole topic; 3 passes ~160s, all topics present. Still a scheduling-decision
  error (writes both "thứ 2" and "thứ 3/4", i.e. Monday vs. Tuesday/Wednesday). The Anthropic API runs 1 pass.
  Provider + model + API key are chosen in the app ("Settings", ⌘,): `app/settings.ts`. Provider and model are written to `config.json`
  (`llm.model` for Anthropic, default `claude-opus-5-6`; `claude-sonnet-5-5` in the list costs half, with "Action items" on par in the measurements below; `llm.openai.model`); keys are encrypted with safeStorage (Keychain) in
  `secrets.json` (0600, one field per provider), and reach the CLI only through env (`ANTHROPIC_API_KEY` / `OPENAI_API_KEY`)
  of the child process, never in config or on the command line. A key saved in the app wins over a key from the
  environment. "Check" on a key calls `GET /models` (no transcript sent) only to see that the key works and that the chosen model exists. The choices stay
  the few names in `adapters/llm/apis.ts` (the provider lists dozens); other names via "Enter another name…".

  OpenAI: `adapters/llm/openai/openai.ts`, Chat Completions via fetch (no extra SDK),
  SSE streaming (`adapters/llm/sse.ts`, shared with llama-local). `max_completion_tokens`, `reasoning_effort` = effort,
  JSON via non-strict `json_schema`. If an older model rejects a parameter (400 naming the parameter), that parameter is dropped
  and the request resent. 429/5xx retried 3 times. Missing key when a provider was chosen explicitly → no summary (no throw: this step
  runs after ASR). Runs in 1 pass like Anthropic, layer 4 on. **Not run yet with a real key**, summary quality not compared yet. Formatting errors (`## ##`, "Ai: Em")
  are fixed by deterministic rules on the JSON fields (`applyRules`, see below), not by relying on the prompt.

## Claude Code (`claude -p`)

`adapters/llm/claude-code/claude-code.ts`, `llm.provider: "claude-code"`, config `llm.claudeCode` (`command` "" = look for it, `model` = what
`claude --model` takes, default `claude-opus-5-6`: full ids as the Anthropic API names them, so the note and Settings name the same model as with the API; aliases work too, `timeoutMs`). Uses the user's own Claude Code and Claude plan: no key in the app.
`auto` never picks it. Runs off this machine, so live-context may use it while recording (`isRemoteLlm`); tầng 4 on, summary in 1 pass, like the APIs.

- One `claude -p --output-format json` process per call; the user prompt on **stdin** (never on the command line), `--system-prompt` = ours,
  `--effort` = our effort (same 5 levels), `--json-schema` = `z.toJSONSchema` **without `$schema`**: the CLI rejects zod's 2020-12 URI
  ("no schema with key or ref"). Answer: `structured_output` (else `result` parsed); `is_error` → Claude Code's own message (usage limit, sign-in, unknown model).
- Isolation, because the transcript is untrusted and the user's Claude Code is set up for their own work: `--tools ""` (nothing said in a
  meeting can run a command), `--setting-sources ""` + `--strict-mcp-config` (no user hooks/plugins/MCP servers see the transcript),
  `--no-session-persistence` (no copy in `~/.claude/projects`), an empty temporary cwd (no CLAUDE.md), and no `*_API_KEY` in its environment
  (ANTHROPIC_API_KEY would bill a key instead of the plan; `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` is kept).
- Finding it (`findClaude`): an app opened from Finder does not have the shell's PATH, so PATH, `~/.local/bin`, `~/.claude/local`,
  `/opt/homebrew/bin`, `/usr/local/bin`, `~/.npm-global/bin` and every nvm version are looked at, and the **newest** install wins (version read
  from the file name of the native installer or the npm package.json, without running it). Seen: a stale 2.0.32 in /opt/homebrew besides
  2.1.273 under nvm; first-found would have picked the old one. An old CLI that does not know a flag → the error says `claude update`.
- In Settings it is the service "Claude", apart from "Anthropic API". Not found: the card says so with a "How to install" button (`CLAUDE_CODE_SETUP_URL`,
  opened in the browser); if it was in use, the local model [stands in](models-ram.md#the-stand-in).
- Measured on M1, Claude Code 2.1.273, `sonnet`: a call has ~2–4 s of overhead (process start + first token); summary of a 5-minute meeting
  (8.5k characters) at effort high 58 s; live-context guess 4.6 s. Summary quality not compared with the Anthropic API on the lab yet.

## Custom: a service by its base URL

In both tasks; the speech side is in [asr.md](asr.md#custom-a-service-by-its-base-url). For text, `llm.provider: "custom"`: any service with the Chat Completions API, through the same adapter as OpenAI (`OpenAICompatProvider`). For comparing models in the app
(OpenRouter has one address for hundreds) and for a server of the user's own (Ollama, LM Studio, one at work). One service at a time per task.

- Config: `llm.custom` (`baseUrl`, `model`, `models` = the names used so far). `src/core/custom.ts`, `src/adapters/custom-service.ts`. It is called by its host: "openrouter.ai".
- **The key** is in `secrets.json` (`customApiKey`) and reaches the CLI as `GOMNOTE_CUSTOM_API_KEY`; the app never passes on one from the shell. Another address drops the saved key and models:
  a key must not end up at another address. No key is fine. Not synced ([sync.md](sync.md#api-keys)).
- **One service for both tasks.** Choosing Custom for the second task takes over address and key of the first, so only a model is left to pick; "Use … here too" does the same later. There is no switch and no
  flag: "shared" means that both addresses are equal. A key typed for the shared address becomes the key of both; another address, or "Remove", concerns only the task it was done in. Each task keeps a copy
  of the key of its own, so that a key never follows a change of address.
- **Checked in two steps.** Address and key (`connectCustom`): the service has to list its models, or to answer an empty request when it has no list. Then the model (`setCustomModel`): a name used for
  the first time has to answer one short question, 90 s at most, no transcript. Only the second proves the key: OpenRouter lists its models without looking at it.
- Until both are there the model on this computer stands in ([models-ram.md](models-ram.md#the-stand-in)).
- **https only**, except for this computer and the local network (`onLocalNetwork`).
- **On this computer** (`localhost`, `127.*`) it counts as a local model: not used while recording, because whisper is loaded. Its memory is not ours to check: no RAM gate, and
  we do not unload its model.
- Layer 4 on, the summary in one pass, no context limit known. A model with a small context, as Ollama sets by default, cuts a long meeting or refuses it: **not handled**.
- The label in the note is the model's name alone, so versions made with different models can be compared.
- For the lab: `run|summarize --llm custom --llm-model <id> --config <file>`, with the key from `scripts/with-keys.sh` or the variable.
- **Thinking models.** Thinking counts against the same output limit as the answer (32,000 tokens for JSON). Seen: `qwen/qwen4-35b-a3b` on OpenRouter, effort high, a 66-minute meeting: cut off after 85 s, no
  summary. A cut answer is asked for again with effort `low`, then `none` (`OpenAICompatProvider.answer`, also for the OpenAI API); the run log has a line with the sizes of thinking and answer. An answer that
  itself fills the limit is not asked for again. Checked with the same meeting and model: at effort high 98,015 characters of thinking and none of answer in 87 s, then at `low` a full summary in 41 s. So the
  notes of such a model can end up written at effort `low`, after a first pass that is paid for and lost.
- **JSON that is not enforced.** The adapter for OpenAI sends `strict: false`, and our prompts only say "the schema given". OpenRouter hands each request to one of the companies that run the model, and by its docs
  some of them take the schema as a hint. Seen with the same meeting and model: an answer after 3 s that was no JSON. So for Custom (`looseJson`) `strict: true` is sent (`false` once the model turns it down) and
  the schema is added to the prompt. Everywhere in this adapter an answer that cannot be used is asked for again, 3 times in all, and thinking left in the answer (`</think>`) is cut off. The run log says who ran the
  model, why the answer was cut or refused, and its first and last 120 characters. One run on OpenRouter since then: usable JSON, no retry for it; the retry itself is **checked only** against a fake server.
- **Not measured yet:** the quality of these models. One meeting read by hand against its transcript, `qwen/qwen4-35b-a3b` (effort `low`) next to Claude Opus 5.5: as many tasks found, but owners missing on some, one
  task doubled, misheard names kept, and a few statements the transcript does not support. One meeting is no measurement; that belongs in the lab.

## Summary returns schema-checked JSON

Principle: "don't build prompt, build schema and rules". The minutes pass (one pass, from the outline, merging parts)
and the missed-topic pass call `llm.json` with a zod schema, not `llm.text` followed by string splitting:
`{ title, todos: [{ owner, task, time }], sections: [{ heading, points: [{ text, time }] }] }`
(`domain/summarize/note.ts`, `SummaryOutput`). A timestamp is a string
`hh:mm:ss` or `""`; an unknown owner is `""`.
- **Rules** (`applyRules`): owner that is a pronoun or "(không rõ)" → `""`;
  a name repeated at the start of the task is dropped; timestamps written inside the text (in parentheses, ranges `a–b`, at the start of the point) move to the time field;
  timestamps past the end of the transcript (+5s) are dropped, the point is kept; "(hạn: không rõ)" ("deadline: unknown") is dropped; duplicate tasks are merged; a point that only repeats a task
  is dropped; groups with the same name are merged; a group named "Việc cần làm" becomes tasks; empty groups are dropped.
- **Markdown is generated only by code** (`renderNote`): `## Việc cần làm` + `- [ ] (<Name>) <task> [hh:mm:ss]` (no tasks:
  `- Không có việc cụ thể.`), then `## <group>` + `- <point> [hh:mm:ss]`. `todos.ts`, the notes screen and version comparison read
  this format. The model does not write markdown, so there are no formatting errors like `## ##`, a "Tên chủ đề" ("Topic name") section, or a table instead of a checklist.
- Passes are merged on data, not on strings: `missingTopics` / `missingMarked` read timestamps from the note (`noteTimes`),
  `addTopic` / `restoreMarked` add to `todos` / `sections`. The outline and the per-part notes are still text (intermediate passes,
  not part of the notes; `markedLines` still reads `VIỆC:` / `CHỐT:`).
- Providers: Anthropic `json` **streams**, `max_tokens` 64000 like `text` (at 16000 the minutes + thinking don't fit, and the SDK
  refuses non-streaming calls larger than that). The helper's `parse` function is not put into the format: with it the stream
  parses by itself before looking at `stop_reason`. OpenAI: non-strict `json_schema`. Local: grammar from the schema, thinking still on
  according to effort, as for `text`.
- Truncation (`max_tokens`) is an **error** (no summary + warning); half the minutes are not kept with a ⚠️ line: truncated
  JSON is unusable.
- `cli summarize` also prints `note` (data after the rules, timestamps in seconds). `--trace`: JSON calls record `output` as JSON.
  `llm.summarySystem` replaces the prompt, but the output always follows the schema: a custom prompt must talk in terms of the fields, not
  markdown (`TIÊU ĐỀ:`, `## Việc cần làm`).
- **Not measured yet with JSON.** The measurements above ("Action items" F1 97% for Sonnet, length, Qwen's missed topics) were taken with markdown output.
  They need re-measuring in gomnote-lab before being trusted: Sonnet 5.5 on the 51-minute meeting (answer key 20 tasks), Qwen3.5-9B the 17-minute sample file (grammar + thinking
  in llama-server not yet run for real with this schema), OpenAI.

## Local model token budget: thinking eats the answer

An 18-minute meeting ("meeting 1" below), when `max_tokens` was taken from the 8192 reserve: **"Không tạo được tóm tắt: LLM output truncated (max_tokens)"**
("Could not create the summary: …"), both during the run and on "Summarize again". Measured on exactly that pass (qwen3.5-9b, the minutes pass from the outline):

| | prompt | generated | time |
|---|---|---|---|
| outline (no thinking, effort medium) | 7 528 tokens | 122 answer tokens | 36 s |
| minutes (thinking + JSON grammar) | 7 777 tokens | **7 867 thinking tokens, 0 answer tokens** → `length` | 469 s |

Three things add up (worth knowing when tuning the budget): (1) llama-server counts **thinking and the answer against one shared `max_tokens`**; (2) Qwen3.5's
chat template opens `<think>\n` already when `enable_thinking` is set (see `/props`), so the model must write `</think>` itself before the JSON grammar
can start — a long chain of thought uses up the whole budget before any word of the minutes; (3) **the reserve in
`maxInputTokens`** (2 × `maxOutputTokens` = 8192) is not the space **actually free** in the context: the prompt takes only
7.8k/32k, so using the reserve as `max_tokens` leaves ~25k of context idle while the request is squeezed to 8k.
Raising the budget does **not** help: rerunning that exact pass with 12 288 tokens, thinking again ate all 12 288 in
679 s, still 0 answer tokens. The chain of thought for this meeting **does not converge** — while the same pass on another 18-minute meeting ("meeting 2",
155 segments, transcript 5 372 tokens) **finished** in 370 s ≈ 6.5k tokens. So just giving it more room is not an option.

The fix (`llama-local.ts`), in two parts:
1. A request's `max_tokens` = `maxOutputTokens` + (`llm.local.thinkingTokens` if thinking), capped by the space actually
   free (`contextSize − prompt − 256`).
   `maxInputTokens` keeps the 2× reserve when thinking is on (not lowered to 32768 − 12288 = 20480) so a ~50-minute meeting still fits in one pass:
   that is the *planning* level, while the request takes extra free space when the prompt is smaller than that.
2. Count thinking tokens inside the stream: past `thinkingTokens` (default **8192**, above the 6.5k that has worked) **stop
   the call** and **rewrite once without thinking** (`chatOrRedo`, used for both `json` and `text`), with one line in
   `pipeline.log`. The cut is on *thinking*, not the total, so the answer always keeps its full `maxOutputTokens`, and
   a failure costs ~7.6 minutes instead of 11.3 minutes.
   `length` then only means the **answer** is too long — a rewrite without thinking can't fix that — so `json` reports an error,
   `text` keeps the truncated version with a ⚠️ line.

Real run on meeting 1 with this fix: thinking still did not converge (used all 12 288 tokens, 679 s) → the fallback pass produced **complete
minutes in 47 s**, with a title and all 3 outline topics.
Without it: no summary, both times.

## Thinking off for the local model

`llm.local.thinking` defaults to **false**. A/B measured on 2 meetings that have a "with thinking" version:

| | with thinking | without thinking |
|---|---|---|
| Meeting 2 (18 minutes, thinking **finished**) | 414.7 s · 9 tasks, 4 groups, 12 points, 423 words, 21 timestamps | **140.1 s** · 7 tasks, 5 groups, 12 points, 447 words, 17 timestamps |
| Meeting 1 (18 minutes, thinking **did not converge**) | 764.0 s (12 288 tokens discarded + fallback pass) · 3 tasks, 3 groups, 11 points, 390 words, 14 timestamps | **135.1 s** · 3 tasks, 4 groups, 14 points, 449 words, 17 timestamps |

**3x** faster when thinking works, **5.7x** when it doesn't. Pass 3 (missed topics, `missingTopics`) still ran in both
meetings and still caught 1 topic — i.e. the safety net in code carries exactly the part that thinking carries when it is on.
With thinking off `maxInputTokens` = 28672 (1× reserve), single-pass budget **26 638** tokens (thinking on: 22 542).

Content differences on meeting 2 (the meeting with both versions to compare): the no-thinking version **merges tasks more** (7 vs. 9), in line
with the rule "one item = one deliverable" — e.g. it merges "finish X" + "send X" into one. But it is also
**worse in places**: 2/7 tasks **lack a timestamp** (the thinking version has 9/9), and 1 task **has no assignee**, which the prompt says to keep only when clearly decided.

**F1 not scored yet** on the lab's answer set — these two meetings have no answer key. To do in the lab: score "Action items" of
Qwen3.5-9B with thinking on/off on a set with answers, and check whether the missing timestamps are a systematic flaw of the no-thinking version.
To turn thinking on: `llm.local.thinking: true`; the budget and fallback pass from the section above apply.

## A smaller local model: Qwen3.5-4B is not good enough

Tried for computers with 8 GB, where the RAM gate refuses the 9B (about 7.3 GiB free needed at 32k; the 4B about 4.6). Q4_K_M from unsloth, 2.7 GB, Apache-2.0.
M1 16 GB, `summarize`, 12k context for both, three meetings (17, 18 and 24 minutes; two of them run twice per model), read against the transcripts by hand, no answer key:

| | 9B | 4B |
|---|---|---|
| Time, 17–18 minutes, one pass | 87–106 s | 40–48 s |
| Time, 24 minutes, three parts | 380–481 s | 176–189 s |
| Who does what (18 minutes) | the lead and the helper of the main task right in 2 of 2 | wrong in 2 of 2: a third person named as the helper |
| Urgent task (18 minutes) | there in 2 of 2 | missing in 2 of 2 |
| Main topics (17 minutes) | all | one missing |
| A decision, or who does a task, turned around | in 2 of 5 runs | in 4 of 5 runs, e.g. "use this material" → "leave it out" |

The 4B also wrote amounts with a unit nobody said (both runs of the 24-minute meeting). Its text reads as well as the 9B's, so the reader has no hint that it is wrong: worse than no summary.
**Not added**; on 8 GB the text model stays a service or "Decide later" ([app.md](app.md#the-ai-models-step)). The 9B is not free of these mistakes either.
Not measured: the 4B's memory in use, its speed on a computer with 8 GB, the 4B with thinking on.

## Summary templates

Content groups and extra rules per meeting type: [summary-templates.md](summary-templates.md). The General template keeps the prompt above identical
byte for byte; other templates only replace the sections part and add rules; the schema and todo rules don't change. Custom templates (heading, description, rules) are
a deliberate exception to "No prompt editing box in the app" below.

## Prompts in one place

All text sent to the LLM (system prompts, merge rules, lead-in text in the user message) lives in `src/domain/prompts/`
(`summary.ts`, `refine.ts`, `terms.ts`, summary table in `README.md`). Modules that use a prompt re-export
the constant names (`SUMMARY_SYSTEM`, `REFINE_SYSTEM`, `TERMS_SYSTEM`…). `test/domain/prompts.test.ts` locks the contract: a JSON prompt mentions only
fields that exist in the schema and mentions all of them (exception stated explicitly: `terms`/`term` of the terms pass, which the prompt calls "THUẬT NGỮ"),
the line format of `OUTLINE_SYSTEM` is readable by `parseTopics`, that of `PART_SYSTEM` by `markedLines`. No prompt editing box in the app.

## Domain-neutral prompts

The app serves many users, each in their own field, so prompts don't hardcode any field.
The base prompt (`domain/prompts/`) only says "cuộc họp tiếng Việt có chèn thuật ngữ tiếng Anh" (a Vietnamese meeting with English terms mixed in). The field comes from 2 sources,
combined into a `<context>` block at the end of the system prompt of **every pass** (layer 4, the summary passes, term suggestions),
`domain/prompts/context.ts`:
- `profile.about`: what users write about themselves and their work ("Settings" → "Profile" → "About you and your work", max 600 characters).
- the meeting's `about` (context guessed while recording or chosen by the user, [language-layers.md](language-layers.md)).
With neither, the prompt is exactly the base version. The examples in layer 4 are "ri pót"/"phít bách" (mishearings of "report"/"feedback"), not tied to any field.
The measurements in this file are for a prompt that names one field; the domain-neutral prompt is **not measured yet** in gomnote-lab. `prompt --json` still prints the base prompt, without `<context>`.
Not done: detecting the field with an LLM when the meeting has no terms (the summary passes read the whole transcript so they understand on their own;
layer 4 only sees one window at a time, so it has the meeting's terms).

The language of the summary (`auto` / `vi` / `en`): [language-layers.md](language-layers.md#summary-language). The measurements in this file are for Vietnamese notes.

## Summary-only for gomnote-lab

- `cli summarize --transcript <file> [--notes f] [--config c] [--llm p] [--llm-model m] [-o out.json]`: runs only the summary
  on an existing transcript (`pipeline/runner.ts` `summarizeTranscript`): exactly the LLM phase of a run (load → summarize →
  unload model), no ASR, no layer 4, no note/dataset written. Transcript file: note.json, `{ segments, speakers? }` or
  a segment array. Prints JSON `{ title, markdown, llmLabel, timings, warnings, steps, calls, sec }` (`steps` = time
  per pass from progress events, `calls` = each LLM call: seconds, characters, tokens as the service counted
  them, thinking and repeated requests included; `requests`, and behind OpenRouter `cost` in dollars and `by`, who ran the model). No summary
  → exit 2. The lab uses it to compare models / run modes / prompts without rerunning whisper. `--trace`: each `calls[i]` also gets
  `system`, `user`, `output` (the lab shows each pass: outline, each part, merge…); `calls[i].step` = the pass being run
  (`pipeline/summary-trace.ts`). The log line `summary: plan one|outline|parts=N (transcript T tokens, budget B)` says
  why that run mode was chosen (API: `no context limit`).
- Config `llm.summarySystem` ("" = `SUMMARY_SYSTEM`): replaces the system prompt of the minutes pass; the user's handwritten notes
  are still appended; the outline / per-part / missing-topic prompts stay unchanged. `prompt --json` also returns `summarySystem`.
- `cli config [--config f]`: prints the effective config (defaults + file) as JSON; the lab reads it to turn "as in the app" into concrete values.

## Scoring action items

- Scoring "Action items" (scorer + hand-made answer key in the private lab repo): a match needs the timestamp
  within a ±20s window **and** a keyword, paired 1–1. Scores (51-minute meeting, answer key 20 tasks): Sonnet F1 97%, Opus 95% (most accurate on who does what),
  GPT-6.2 84% (padded with 6 status items).
  F1 varies between runs by ±6 points (Sonnet 5.5, the 51-minute meeting, 3 runs per configuration): comparing a single run is not enough.
  Opus's layer-4 transcript led to 1–2 content errors in the summary ("stack", "data") in all 7 runs; Sonnet's transcript had 0 errors.

  No separate "Action items" extraction pass per 10-minute window (JSON with quotes, checked by code, so a cheap model can catch up with Opus):
  measured, recall went up but precision dropped sharply (counts status described as "will do" as tasks, short windows can't merge
  tasks mentioned several times), F1 went down. Each API runs one pass.

  The Anthropic default is `claude-opus-5-6`, **not measured yet**: the Opus scores above were recorded before 5.6 was added to the app.
