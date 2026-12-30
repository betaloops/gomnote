# Language layers (1/3/4)

The core: prompt biasing, the transcription fix table, LLM refine. Overview: CLAUDE.md "Language layer architecture"; terms: [terms.md](terms.md).

Design notes: how this part works, why, and the measurements so far.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Meeting language

`domain/lang/meeting-language.ts` `forMeetingLanguage(cfg, language)` is the only place that says what a language changes; the CLI (`run`, `live`) applies it
with the session's language, the app with that of the meeting being recorded. `vi` = the config unchanged. `en`:
- Layer 1: `"A meeting about {terms}."`, never the guessed context (a Vietnamese sentence; the guess is off).
- Layer 3 off: it corrects Vietnamese phonetic spellings and look-alikes, and in English speech "headline" is a real word, not a misheard "deadline".
- Layer 4 and the summary: same prompts + one block saying the transcript is English, don't translate it (`prompts/context.ts`).
- Term suggestions off (during and after the meeting): their candidates are words that cannot be Vietnamese, i.e. every English word.

Checked on one synthetic 15 s clip (large-v3-turbo, no LLM). **Not measured yet** on a real English meeting; layer 4 in `en` not tried yet.

## Summary language

Config `llm.summaryLanguage`: `auto` (default), `vi` or `en`; Settings → AI models, beside "Text model". It counts from the next summary, "Summarize
again" of an old meeting included.
- **`auto` = the language most of the transcript is in** (`mostSpoken`, `domain/lang/meeting-language.ts`), not the meeting language setting: Soniox writes what it hears,
  so a `vi` meeting held in English has an English transcript. Counted by words: a text where 30% or more carry Vietnamese marks is Vietnamese. Measured: README.md 0.70,
  the window's Vietnamese texts 0.81, a sentence crammed with English terms 0.41, English 0.00–0.02. The threshold is on the low side on purpose: Vietnamese with
  English terms must stay Vietnamese. Under 20 words: the meeting's own language. This reads finished text; whisper itself is still forced ([ADR 0004](../decisions/0004-language-vi-hard.md)).
- **Vietnamese notes use the measured prompt, byte for byte.** For English notes `prompts/language.ts` swaps the phrases of the Vietnamese prompts that would end up in the notes
  or ask for Vietnamese (`IN_ENGLISH`; a test fails when one is no longer in a prompt), and the block of `prompts/context.ts` says it again at the end.
- **What code writes** (`NOTE_WORDS`): "Action items", "No action items.", "Other", "Me"/"Them". The language of a summary is not stored: its action items heading
  tells, or its words once the user renamed that (`noteLanguage`), and line edits, "Check" and "Make it shorter" follow it.
- **A voice without a name** is "Người mới N" in Vietnamese notes, "Speaker N" in English ones (`labelsIn`, `speakerLabelsStage`): set before the summary is written, also by
  "Summarize again" in the other language. It follows the notes, not the UI language: the summary has the same words, and naming the speaker replaces them there.
- Built-in templates have English headings (`HEADINGS_EN`). Headings of the user's own templates stay as typed.
- Still Vietnamese in the .md of an English summary: "Ghi chú của tôi" and "Tôi" / "Họ" in the transcript.
- Tried on 2 made-up meetings of 1.5–2.5 minutes with Claude Opus 5.6 (English → English, Vietnamese → Vietnamese, and each into the other): right language, headings and owners in all 4.
  **Not tried** with the local model or on a real meeting; quality of English notes not measured.

## Modules and layer 1 A/B

- `src/domain/lang/` layer 1 (glossary), layer 3 (lexicon), layer 4 (refine), normalize.
  Layer 1 A/B: 15 minutes of a 51-minute meeting (customer service, track them), large-v3, layers 3/4 and speakers off; re-running
  the same config gives **exactly the same words** (differences come from the prompt, not randomness). No prompt (B) / tags `ads,content`
  as in the original run, wrong topic (A) / A + 13 customer-service terms (C) / C + "chat, call" (D):
  - With a prompt, even on the wrong topic, punctuation ×4 (54 → 200), numbers as "70%", and English words **not in the prompt** are also more
    correct (call 4 → 7, "đặt API" → "đạt KPI"). No speech lost (word count differs < 1% after mapping "%" back to "phần trăm").
  - On-topic terms (C vs A): batch 1 → 6, ticket 9 → 12, "xin sát"/"hết cao"/"ta ghét"/"e-talk" → CSAT/headcount/
    Target/SkyTalk. With wrong tags the specific words stay as wrong as with no prompt.
  - The prompt **pulls similar-sounding words toward the terms**: C writes "chat" (a channel name) as "CSAT" 6–7 times; A writes "trát" ×4, "các kênh" →
    "casting"; the original run "accept offer" → "ad set offer". This error looks like a correct term, so it's hard to spot.
  - Adding easily-confused words to the prompt (D) fixes "chat" (CSAT 10 → 6, 2–3 doubtful spots left) but **batch 6 → 1, headcount 4 → 2**
    even though the prompt still has both. The per-word effect is unstable: changing 2 words in the prompt flips results for other words. Don't tune
    the prompt error by error and conclude from one run; compare the whole meeting.
  - With correct tags (`marketing, software, csr, review-team`, a dedicated glossary with CSR/CSAT/headcount, products
    SkyTalk/SkyVoice/Nova Mobile in `core`): no tags = 15 `core` terms (E) vs with tags = 28 (F), 75 differences. Reading the term-related
    spots by hand: F is more correct in ~15 (Headcount, go live, SkyVoice, SkyTalk, Nova Mobile, target, ticket follow up, CSR…), E is more correct in ~7 ("tích kít" vs ticket, "đặt ra cái" vs "đặt target", "TeamFast"/"Don't"/"Talking"/"planning"
    instead of "team chat"/"đầu"/"tracking"/"training"). F's wins are concentrated in a few chunks; F invents more English words (the same
    side effect as above). Both are far better than no prompt (punctuation 220–232 vs 54).
  - Conclusion: keep layer 1 and feed it on-topic terms; the gain is largest when the terms match the content. No reference yet, so
    no WER; the numbers above are term counts + reading the diff by hand (`domain/output/diff.ts`).

- **Topic sentence, few terms, people's names** (gomnote-lab experiment #4): clip "video review"
  (7.6 minutes, 631 reference words, the only clip with a reference transcript), large-v3, layer 2 WER (deterministic, 1 run/config):
  | | Prompt sentence | WER | sub/del/ins |
  |---|---|---|---|
  | A | list (the app with no context): "Cuộc họp về {18 thuật ngữ}." | 51.8% | 49/43/235 |
  | B | topic only: "Cuộc họp review video giới thiệu cho sự kiện của Lumen." | 43.6% | 53/85/137 |
  | C | B + "Bàn về SkyTalk, Nova Mobile, SLA và lỗi hình ảnh." | **38.7%** | 58/32/154 |
  | D | C + "với {tên 4 người}" (4 people's names) | 38.2% | 56/32/153 |
  | E | A + people's names | 52.9% | 99/22/213 |
  A topic sentence instead of a long list: −8 points (mostly fewer insertions); adding a few on-topic terms: another −5. Names: one name
  (said 4 times) 0 → 4 correct, but inserts two names that nobody said (each once) → net ~0 (−0.5 for C, +1.1 for A), within
  the variation from changing the prompt (~3% of words, experiments #2/#3). **One clip**: clear direction for topic + few terms; no gain seen from names yet.
- **Meeting context** (following #4): `session.json.about` (`RecordingSession.setAbout`). With `about`, layer 1 is always
  `"{bối cảnh}. Bàn về {≤ 6 thuật ngữ của buổi, theo thứ tự}."` (`buildTopicPrompt`); terms already in the sentence aren't repeated,
  a sentence over budget is cut at a word boundary. No `about` → list. The near-live worker re-reads `about` together with the
  terms (`LiveTerms`, ≤ 2 s) → applies from the next chunk. The actual sentence sent to whisper is shown on the recording screen (`AppState.recording.prompt`,
  `livePrompt`: hidden when no prompt is sent, e.g. Soniox). In the app, `about` comes from the guessed context (below); there is no input
  box. CLI: `run --about`, `prompt --about` (`run --session` takes the session's `about`). Per #4, people's names in the context tend
  to get inserted into the transcript.
  Measuring context sentences (gomnote-lab #5, #6, same clip as #4, layer 2 WER; list = A of #4 = 51.8%):
  | | Prompt sentence | WER | sub/del/ins |
  |---|---|---|---|
  | C (#4) | "Cuộc họp review video giới thiệu cho sự kiện của Lumen. Bàn về SkyTalk, Nova Mobile, SLA và lỗi hình ảnh." | 38.7% | 58/32/154 |
  | F | context = sentence B of #4, the app adds the meeting's first 6 terms (onboarding, KPI, SkyTalk, CSR, NPS, OKR) | 42.0% | 55/81/129 |
  | H | context as a user would type it: "Review video giới thiệu cho sự kiện của Lumen, bàn SkyTalk, Nova Mobile và lỗi hình ảnh." | 44.5% | 99/60/122 |
  | G | H + 6 terms added by the app | 44.7% | 72/96/114 |
  | I | "Cuộc họp " + H | 47.7% | 59/94/148 |
  | J | "Cuộc họp " + G | 46.9% | 73/89/134 |
  Re-running C gives exactly 38.7% (deterministic). Every context sentence beats the list by 4–13 points. The 6 terms the app adds: ~0
  (G≈H, J≈I). Wording the same content differently shifts up to 9 points (38.7–47.7), with no visible pattern (adding "Cuộc họp" at the start
  is actually worse) → do **not** rewrite the given context sentence (`--about`). Still 1 clip: more reference transcripts needed before tuning further.
- **Guessed context, user enters nothing** (users won't enter the right context themselves). `domain/lang/meeting-context.ts`:
  - `saidTerms`: terms already heard, found by code: the meeting's terms (≥ 1 time, including layer 3 variants), library terms not yet in the
    meeting (≥ 2 times, like `liveTermHints`), words close to library terms (≥ 3 times, `SIMILAR_MIN`). Outputs only the library spelling.
  - `guessContext`: 1 LLM pass (`prompts/meeting.ts` `CONTEXT_SYSTEM`, effort low, ~2 s with an API) reads the transcript up to minute N →
    JSON (format: "Context: scored options" below). `checkContext`: `sure` false → drop; terms only taken from `saidTerms`; topic longer than 14 words → cut at a
    comma; names/codes in the topic (mid-word capitals, digits, capitalized) must be a heard term or said ≥ 2 times (stops misheard words from
    coming back into the prompt); common words ("video", "backdrop") are allowed even if absent from the transcript. Sentence from a fixed template
    `"Cuộc họp {topic}. Bàn về {thuật ngữ}."`, terms: LLM-chosen → heard → the rest of the meeting's (`promptTermOrder`).
  - CLI `live-context --transcript f --at 240 --terms … [--llm] [--no-llm]` → JSON `said`, `guess`, `checked`, the `prompts` sentences.
  Measured (gomnote-lab #7, same clip; each run guesses 1 context, from the layer 2 transcript of the list (#4 A) up to minute 4,
  claude-sonnet-5-5; at minutes 2 and 3 the model itself reported `sure: false`):
  | | Prompt sentence | WER | sub/del/ins |
  |---|---|---|---|
  | | list (#4 A) | 51.8% | 49/43/235 |
  | | hand-written sentence (#4 C) | 38.7% | 58/32/154 |
  | A | guess 1: "Cuộc họp rà soát tiến độ hình ảnh và video cho sự kiện. Bàn về Lumen, onboarding, KPI, SkyTalk, CSR và NPS." | **41.5%** | 55/47/160 |
  | C | guess 2: "Cuộc họp review tiến độ làm hình ảnh, video và ấn phẩm. Bàn về {như A}." | **42.6%** | 74/41/154 |
  | B | guess 1, only "Bàn về Lumen." | 53.7% | 103/29/207 |
  | D | guess 2, only "Bàn về Lumen." | 51.7% | 57/44/225 |
  Automatic guess + the meeting's terms: −9 to −10 points vs the list, 3–4 points worse than the hand-written sentence; 2 guesses with different wording give similar
  numbers. Keeping only the heard terms (1 word) loses the whole gain (insertions jump): keep the meeting's terms filling in after the heard
  terms. This is the WER when the sentence is used for the **whole meeting** (i.e. with the start re-recognized after the meeting, see below); during the meeting only
  the part after minute 4 benefits. Still 1 clip.
- **Guessed context in the app**: `app/live-context.ts` `LiveContextGuesser`, receives near-live transcript
  pieces like `LiveTermSuggester`. **Until the user picks**, it calls `guessContext` at each of `GUESS_AT_SEC` (minutes 4, 6, 9, 12, 15 of
  transcript), at most 5 calls, each reading the whole transcript so far: the first minutes are often greetings or too vague. Failed and unsure
  calls count too. Calls are ≥ `GUESS_GAP_SEC` (120 s) of transcript apart (a lagging transcript can jump past several times). Minute 15 is the last because
  re-recognition (below) stops there (`STALE_REDO_MAX_SEC`). A usable guess is written to `session.json.about` +
  `aboutAuto: true` + `heardTerms` (model-chosen terms, then heard terms, minus terms the user said no to).
  - **Keeping the sentence stable** (each sentence change shifts ~3% of words): from the second call on, the prompt gets the earlier options (`<previous>`,
    `CONTEXT_PREVIOUS_RULE`) and asks to copy one that is still right word for word. Same best option → `about` and `heardTerms` stay, only the other options and scores change.
    A later unsure / rejected / failed call keeps the earlier options.
  - **The user's notes**: "My notes", when not empty, go along (`<notes>`, `CONTEXT_NOTES_RULE`, first 4000 characters). Names typed there may be used in the
    topic even if said < 2 times (typed, so not a mishearing).
  - No notes and no earlier options (first call, the lab's `live-context`) → the prompt has neither part.
  - No usable option after the last call → `gave-up`. A resumed recording counts its own part's transcript; if options already exist, it does not guess again.
  - Not measured yet: how often later guesses improve the topic, and how well models keep the earlier wording.

  The near-live worker re-reads it within ≤ 2 s → from the next chunk, sentence = `"Cuộc họp {topic}. Bàn về {heardTerms, rồi thuật
  ngữ còn lại của buổi}."`. The user picks an option (below) → no more guessing; a model answer arriving after the user has
  picked is dropped. Only **API** models (`liveLlm`: `resolveLlm` resolves to
  Anthropic/OpenAI; local LLM → no guessing, RAM rule: whisper is loaded), key obtained like other commands (`ai.childEnv`).
  The transcript so far (at most ~15 minutes) and the notes go to that API during the meeting (just as the summary sends the whole meeting afterwards). Off: `live.autoContext: false`; no
  prompt sent (Soniox, layer 1 off, no near-live) → no guessing, no context line. State `AppState.recording.context`
  (`waiting | guessing | done | off` + `no-api | disabled | no-prompt | gave-up`) → short text on that line, in full when open.
  The post-meeting pipeline (`run --session`) uses the session's `about` + `heardTerms`; the part before the guess is re-recognized (below).
- **Re-recognizing the part before the context**: `run --session` (run by the app after recording stops) reads `live.jsonl` with
  `beforeContext(about)` (`pipeline/live/store.ts`): a chunk recognized with a prompt sentence that **does not yet contain** `about` (a chunk's sentence =
  the nearest `prompt` line before it, the worker writes sequentially) and starting before `STALE_REDO_MAX_SEC` (900 s) is not reused, but left for
  the batch pass to recognize again with the final sentence (same path as weak chunks). No `about` or `--no-prompt` → reuse every chunk. Terms
  added after the context exists (sentence still contains `about`) don't trigger re-recognition. Test session in the app (lab clip, audio-mock,
  context guessed at ~4 minutes): 8 chunks 0–255 s re-recognized, ASR +36–44 s.
  Measured (lab data #4 A, #7 A/C: same chunk boundaries, only the prompt sentence differs): the guessed sentence helps almost **only in the first 4 minutes** (75.4% →
  45.0%), after minute 4 it's on par with the list (26.2% / 28.0%) → on this clip, without re-recognition the whole meeting is 46.0%, with re-recognition
  31.8% (list 42.5%). Numbers computed within the reference transcript windows (below).
- **Context: scored options, no input box**. Each LLM pass
  (from ~4 minutes on) returns structured JSON (`ContextOutput`, domain/lang/meeting-context.ts; prompt `CONTEXT_SYSTEM`):
  `{ contexts: [{topic, score}], terms: [{term, score}], sure }`: 1–3 contexts (6–10 words, score 0–1 self-rated by the model) and ≤ 6
  terms chosen from the heard list. `checkContext` checks each topic as above (drops "(cuộc) họp", cuts at a comma if > 14 words,
  proper names must be in the transcript), dedupes, clamps scores to 0–1, at most `CONTEXT_OPTIONS` (3), sorted by score; terms keep only those
  in `said`. The highest-scored option is **applied right away** (`setAbout(best, auto, options)`, stored in `session.json.aboutOptions`), without
  waiting for the user. The recording screen shows a context line in the transcript card (the one in use), which opens to the option list with % (the one in use highlighted), "None of these", and the sentence sent to
  whisper. Clicking an option = IPC `chooseAbout(id, index)` → `LiveContextGuesser.choose(i)`: writes that `about` (drops `aboutAuto`),
  stops guessing (clicking the one already in use keeps it); `-1` = none → drops `about`, layer 1 falls back to the list form. Changing the option makes chunks recognized with the old sentence
  get re-recognized after the meeting (`beforeContext(about)`, above). The score is the model's, not WER: not measured yet whether the score correlates with
  WER. There is no context input box during the meeting, nor after. CLI `live-context` also prints
  `prompts.options` (each option with its sentence for whisper) and `prompts.heard`; without `--topic` the meeting has no terms yet
  (like the app; the `core` tag, which is nearly the whole library, is not counted). The lab measures with `npm run lab -- context` / `creport`.
- **The lab clip's reference transcript has gaps**: 28 segments, missing 0–26 s, 76–115 s, 213–226 s… even though people are speaking.
  The lab's WER is computed over the whole output → correctly recognized speech in the gaps becomes "insertions". Recomputing #4–#7 only within windows that have a reference
  (a hyp segment whose center is in [s−1.5; e+1.5] of a reference segment): ranking unchanged (list 42.5%, hand-written sentence C 30.5%, guessed sentences
  31.8–33.5%, "Bàn về Lumen." 41.4–45.5%); 43–69 words outside the windows in every config. Re-recognition measured on a session recorded in the app can't
  be compared this way (segments after sentence joining are long and span the gaps). → The lab scores within windows (score v3, by word,
  not by segment; see the lab's CLAUDE.md): #4 A 38.2%, C 26.5%; #7 A 28.2%, C 29.3%, B 41.7%, D 37.9% — absolute numbers lower than
  the tables above, same ranking. The tables above keep the whole-output numbers to match the lab's records.
- **Whisper copies the prompt sentence**: "Bàn về onboarding, KPI, SkyTalk, CSR, NPS và OKR." as speech, in 6/8 lab runs
  with a "Bàn về …" sentence (all at 136 s) and at the start of the test session (along with real speech lost at 25–42 s). `filterSegments(segs, prompt)`: a segment of ≥ 2 words
  lying entirely within the prompt sentence → dropped (`prompt-echo`), and counted as hallucination for the no-prompt rerun (pitfall #4). Also applied when reading
  `live.jsonl`.
- **Per-segment terms: not doing it** (idea from CB-Whisper, arXiv 2309.09552: detect terms on the encoder
  then put only the detected terms into the prompt). A cheap version was measured without changing the architecture; it's not in the code. Method: each chunk is heard a first time with **only the context sentence**; look for the meeting's terms
  in the first-pass text (exact spelling or layer 3 variant, like `saidTerms`); if found, hear it again with `buildTopicPrompt(sentence, those
  terms)` and keep the second pass, otherwise keep the first. Batch only (`transcribeTrack`). Unlike CB-Whisper, detection is on whisper's text (not on the
  audio), so if the first pass mishears beyond what layer 3 catches, the term is missed. Goal: less pulling of similar-sounding words ("chat" → "CSAT") in segments where no term is said.
  Measured (gomnote-lab #11, #12, large-v3, layer 3 on, 1 run/config):
  - #11 clip "video review" (full reference): almost nobody says a term (Lumen ×1, SLA ×1) → 0/13 chunks re-heard, output identical to
    "context sentence only". Side finding: dropping the tail "Bàn về {thuật ngữ cả buổi}" is **3–4 points worse** (38.0 → 41.2; 39.1 → 43.1) even though those
    terms are hardly said: the tail helps for reasons other than the terms.
  - #12 "Họp tuần" (47/270 reference segments, 913 syllables): sentence #8 C + "Bàn về content và Review" for the whole meeting 9.9% (90 errors) / sentence only 10.8%
    (99) / sentence + per segment **9.4% (86)** / the app's default sentence 10.4% (95). 57/122 chunks re-heard. A 4-error difference = within the variation
    from changing the prompt sentence. Correct terms: 19 / 16 / 16 / **22** of 22 (two in-house names 0/2 and 1/2 without the tail). ASR +46% (907 vs 623 s).
  Conclusion: no clear gain, slower, worse on terms → not doing it. If retried: keep the whole-meeting tail and only **add** the chunk's
  terms, and more reference transcripts with many terms are needed.

## Lexicon sets shipped with the app

- `data/lexicon/*.json` — the transcription variant sets (layer 3): `general.json` (English words spoken across many fields: deadline, budget,
  KPI…) and field-specific sets (`marketing.json`, …). `lexiconPacks` (core/config.ts) loads **every** file in the directory by name, then
  the user's `~/Library/Application Support/gomnote/data/lexicon.json` (the last file, where "Is this … misheard?" writes new variants).
  When files share a term, their variants are merged (`mergeLexicon`).
- An entry only has an effect when that term is one of the meeting's terms or in the user's library (see [terms.md](terms.md)),
  so loading all sets doesn't bother people outside that field. No set is the "default for audience X": adding a field = adding a
  file in the same format, no code change. The glossary has no seed, only the general starter set ([terms.md](terms.md)).
