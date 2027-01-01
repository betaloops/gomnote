# Language layers (1/3/4)

The core: prompt biasing, the transcription fix table, LLM refine. Overview: CLAUDE.md "Language layer architecture"; terms: [terms.md](terms.md).

Design notes: how this part works and why.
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

## Layer 4: what an edit may not change

`acceptEdit` (`domain/lang/refine.ts`) checks every edit in code, whatever the prompt says. Length, word count and similarity stop shortening and paraphrasing, but not one small word that turns the sentence around:
"không đồng ý" → "đồng ý", "15 triệu" → "50 triệu". So `changedMeaning` (`domain/lang/meaning-guard.ts`) also refuses an edit that changes, drops, adds or reorders a number, a date or time word, or a negation
(Vietnamese and English).
- Compared with diacritics: without them "năm" = "nam", "hai" = "hại".
- English terms are often heard as number words ("ba cờ lóc" = "backlog"). Such a word may go when it is part of the term's sound. A test over `data/lexicon/` keeps every known variant → term accepted.
- **A word may not change only in its diacritics** (`changedMarks`): "bán" → "bàn" is another word, and length and similarity are compared without diacritics, so they see no change at all. Allowed:
  one of the meeting's terms said in full ("Đà Nặng" → "Đà Nẵng" when "Đà Nẵng" is a term), and an English word heard with a tone ("chát" → "chat": a Vietnamese word ending in p, t, c or ch always has a
  tone mark). "hoà" and "hòa" count as the same word. The price: a name not among the terms that was heard with the wrong mark stays wrong.
- One refused word refuses the whole segment's edit, so a right fix in the same segment is lost with it.
- A refused edit keeps the layer 3 text, and is counted like the other refusals (`layer4Rejected`).
- Not caught: other words that change the meaning, such as a person's name ("Hùng" → "Hương"). Names are among what layer 4 is there to fix.

## Modules and layer 1 A/B

- `src/domain/lang/` layer 1 (glossary), layer 3 (lexicon), layer 4 (refine), normalize.
  What the layer 1 A/B runs in gomnote-lab decided (large-v3; re-running the same config gives **exactly the same words**, so differences come from the prompt, not randomness).
  The samples are too small to publish figures:
  - With a prompt, even on the wrong topic, punctuation, numbers ("70%") and English words **not in the prompt** come out better. No speech is lost.
  - On-topic terms are heard clearly better. With wrong tags the specific words stay as wrong as with no prompt.
  - The prompt **pulls similar-sounding words toward the terms**: "chat" → "CSAT", "các kênh" → "casting", "accept offer" → "ad set offer". This error looks like a correct term, so
    it's hard to spot.
  - Adding easily-confused words to the prompt fixes those and breaks others that are still in it. The per-word effect is unstable: don't tune
    the prompt error by error and conclude from one run; compare the whole meeting.
  - Conclusion: keep layer 1 and feed it on-topic terms; the gain is largest when the terms match the content.
- **Topic sentence, few terms, people's names** (gomnote-lab #4): a sentence saying what the meeting is about beats a long term list, and a few on-topic terms after it help further.
  People's names: no gain seen, and names nobody said get inserted.
- **Meeting context** (following #4): `session.json.about` (`RecordingSession.setAbout`). With `about`, layer 1 is always
  `"{bối cảnh}. Bàn về {≤ 6 thuật ngữ của buổi, theo thứ tự}."` (`buildTopicPrompt`); terms already in the sentence aren't repeated,
  a sentence over budget is cut at a word boundary. No `about` → list. The near-live worker re-reads `about` together with the
  terms (`LiveTerms`, ≤ 2 s) → applies from the next chunk. The actual sentence sent to whisper is shown on the recording screen (`AppState.recording.prompt`,
  `livePrompt`: hidden when no prompt is sent, e.g. Soniox). In the app, `about` comes from the guessed context (below); there is no input
  box. CLI: `run --about`, `prompt --about` (`run --session` takes the session's `about`). Per #4, people's names in the context tend
  to get inserted into the transcript.
  In gomnote-lab #5 and #6 every context sentence beat the list, and the terms the app adds after it changed little. Wording the same content differently moves the result with no visible
  pattern (adding "Cuộc họp" at the start did not help) → do **not** rewrite the given context sentence (`--about`). One later run went the other way ([asr.md](asr.md#lighter-local-engines-large-v3-turbo-and-tinyasr)). More reference transcripts are needed before tuning further.
- **Guessed context, user enters nothing** (users won't enter the right context themselves). `domain/lang/meeting-context.ts`:
  - `saidTerms`: terms already heard, found by code: the meeting's terms (≥ 1 time, including layer 3 variants), library terms not yet in the
    meeting (≥ 2 times, like `liveTermHints`), words close to library terms (≥ 3 times, `SIMILAR_MIN`). Outputs only the library spelling.
  - `guessContext`: 1 LLM pass (`prompts/meeting.ts` `CONTEXT_SYSTEM`, effort low, ~2 s with an API) reads the transcript up to minute N →
    JSON (format: "Context: scored options" below). `checkContext`: `sure` false → drop; terms only taken from `saidTerms`; topic longer than 14 words → cut at a
    comma; names/codes in the topic (mid-word capitals, digits, capitalized) must be a heard term or said ≥ 2 times (stops misheard words from
    coming back into the prompt); common words ("video", "backdrop") are allowed even if absent from the transcript. Sentence from a fixed template
    `"Cuộc họp {topic}. Bàn về {thuật ngữ}."`, terms: LLM-chosen → heard → the rest of the meeting's (`promptTermOrder`).
  - CLI `live-context --transcript f --at 240 --terms … [--llm] [--no-llm]` → JSON `said`, `guess`, `checked`, the `prompts` sentences.
  In gomnote-lab #7 an automatic guess + the meeting's terms did better than the list and a little worse than a hand-written sentence; at minutes 2 and 3 the model itself was still unsure.
  Keeping only the heard terms loses the gain: keep the meeting's terms filling in after them. This is with the sentence used for the **whole meeting** (i.e. with the start
  re-recognized after the meeting, see below); during the meeting only the part after the guess benefits.
- **Guessed context in the app**: `app/live-context.ts` `LiveContextGuesser`, receives near-live transcript
  pieces like `LiveTermSuggester`. **Until the user picks**, it calls `guessContext` at each of `GUESS_AT_SEC` (minutes 4, 6, 9, 12, 15 of
  transcript), at most 5 calls, each reading the whole transcript so far: the first minutes are often greetings or too vague. Failed and unsure
  calls count too. Calls are ≥ `GUESS_GAP_SEC` (120 s) of transcript apart (a lagging transcript can jump past several times). Minute 15 is the last because
  re-recognition (below) stops there (`STALE_REDO_MAX_SEC`). A usable guess is written to `session.json.about` +
  `aboutAuto: true` + `heardTerms` (model-chosen terms, then heard terms, minus terms the user said no to).
  - **Keeping the sentence stable** (each change of the sentence also changes words elsewhere): from the second call on, the prompt gets the earlier options (`<previous>`,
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
  Anthropic/OpenAI or another service off this computer; never a local model, RAM rule: whisper is loaded). With the local LLM chosen there is no guess, **even when an API key is saved**:
  whoever chose it expects that nothing is sent. The key is obtained like other commands (`ai.childEnv`).
  The transcript so far (at most ~15 minutes) and the notes go to that API during the meeting (just as the summary sends the whole meeting afterwards). Off: `live.autoContext: false`; no
  prompt sent (Soniox, layer 1 off, no near-live) → no guessing, no context line. State `AppState.recording.context`
  (`waiting | guessing | done | off` + `no-api | disabled | no-prompt | gave-up`) → short text on that line, in full when open.
  The post-meeting pipeline (`run --session`) uses the session's `about` + `heardTerms`; the part before the guess is re-recognized (below).
- **Re-recognizing the part before the context**: `run --session` (run by the app after recording stops) reads `live.jsonl` with
  `beforeContext(about)` (`pipeline/live/store.ts`): a chunk recognized with a prompt sentence that **does not yet contain** `about` (a chunk's sentence =
  the nearest `prompt` line before it, the worker writes sequentially) and starting before `STALE_REDO_MAX_SEC` (900 s) is not reused, but left for
  the batch pass to recognize again with the final sentence (same path as weak chunks). No `about` or `--no-prompt` → reuse every chunk. Terms
  added after the context exists (sentence still contains `about`) don't trigger re-recognition.
  In the lab the guessed sentence helped almost **only in the minutes before the guess**, which is why that part is recognized again.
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
- **Whisper copies the prompt sentence**: "Bàn về onboarding, KPI, SkyTalk, CSR, NPS và OKR." as speech, seen in most lab runs
  with a "Bàn về …" sentence and in a test session in the app. `filterSegments(segs, prompt)`: a segment of ≥ 2 words
  lying entirely within the prompt sentence → dropped (`prompt-echo`), and counted as hallucination for the no-prompt rerun (pitfall #4). Also applied when reading
  `live.jsonl`.
- **Per-segment terms: not doing it** (idea from CB-Whisper, arXiv 2309.09552: detect terms on the encoder
  then put only the detected terms into the prompt). A cheap version was measured without changing the architecture; it's not in the code. Method: each chunk is heard a first time with **only the context sentence**; look for the meeting's terms
  in the first-pass text (exact spelling or layer 3 variant, like `saidTerms`); if found, hear it again with `buildTopicPrompt(sentence, those
  terms)` and keep the second pass, otherwise keep the first. Batch only (`transcribeTrack`). Unlike CB-Whisper, detection is on whisper's text (not on the
  audio), so if the first pass mishears beyond what layer 3 catches, the term is missed. Goal: less pulling of similar-sounding words ("chat" → "CSAT") in segments where no term is said.
  In gomnote-lab #11 and #12: no clear gain, a noticeably longer ASR step, and in-house names lost once the tail "Bàn về {thuật ngữ cả buổi}" is gone. The tail helps even when its terms are hardly said.
  Conclusion: not doing it. If retried: keep the whole-meeting tail and only **add** the chunk's
  terms, and more reference transcripts with many terms are needed.

## Lexicon sets shipped with the app

- `data/lexicon/*.json` — the transcription variant sets (layer 3): `general.json` (English words spoken across many fields: deadline, budget,
  KPI…) and field-specific sets (`marketing.json`, …). `lexiconPacks` (core/config.ts) loads **every** file in the directory by name, then
  the user's `~/Library/Application Support/gomnote/data/lexicon.json` (the last file, where "Is this … misheard?" writes new variants).
  When files share a term, their variants are merged (`mergeLexicon`).
- An entry only has an effect when that term is one of the meeting's terms or in the user's library (see [terms.md](terms.md)),
  so loading all sets doesn't bother people outside that field. No set is the "default for audience X": adding a field = adding a
  file in the same format, no code change. The glossary has no seed, only the general starter set ([terms.md](terms.md)).
