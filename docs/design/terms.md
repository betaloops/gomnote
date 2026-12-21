# Terms and suggestions

The glossary (term library), each meeting's terms, term suggestions. The library lives in **Settings → Terms**; no grouping.

Design notes: how this part works, why, and the measurements so far.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Flat A→Z library, new meetings start with no terms

No grouping; the goal is for the app to find terms for the whisper prompt **by itself**, the user only answers "Yes"/"No".
- **Library**: a flat list, sorted A→Z (`localeCompare("vi", {sensitivity: "base"})`), split by first letter (diacritics removed; not a letter
  → "#"), a search box that filters in place, an add box, × to delete. `GlossaryRepo.addTerm(raw)` writes a new term to tag `core`, priority 90 (the
  glossary file has `tags`, used by the lab's CLI `--topic`); duplicate → `TermExistsError`. Terms from the base glossary file
  (outside the user's file) cannot be deleted. Queue: a spelling box + "Add" (`acceptTerm(key, term)`).
- **Not present**: groups in the app, a folder's default group (`folders.json` has no `tags`), group suggestions, tags in term
  suggestions.
- **New meeting = `terms: []`**. During recording, term suggestions (section "Term suggestions during recording") add terms heard with certainty; the user
  clicks "Yes" / "No" for the doubtful ones; with no answer, the scoring rules decide (known/similar ≥ threshold go in, new never
  goes into the prompt). The LLM's context guesses (from 4 minutes on) also returns `terms` (only ones in the heard list), see
  [language-layers.md](language-layers.md).
- **After the meeting, layer 3** = the meeting's `terms` + `libraryTermsSaid` (domain/lang/meeting-context.ts): library terms said ≥ 2 times
  (`LIBRARY_SAID_MIN`, correctly spelled or a lexicon variant), so a meeting with no terms still gets fixed by layer 3. Log
  "tầng 3: + N library terms said".

## Terms in the UI and per meeting

**The "Terms" section** (in Settings, after "Models"): the app manages its own **term library**, and terms recognized automatically from meetings
enter the library **only when the user agrees**.
1. The sidebar has only Home + folders. The count of terms waiting for review (`AppState.termsPending`, recounted when the meeting list changes,
   500ms delay) shows on the "Terms" section of Settings and on the Settings button at the bottom of the sidebar; while terms wait for review (and no
   model is downloading), that button opens the "Terms" section directly. `GOMNOTE_SCREENSHOT_VIEW=terms` = `settings:terms`.
2. The user doesn't have to type anything: terms **heard with certainty** go into the meeting on their own, without asking: library terms said ≥ 2 times (including layer 3
   variants) or present in the notes, words close to a library term heard ≥ 3 times (`SIMILAR_MIN`). They show as a "×" chip ("Not “{term}”":
   removes it from the meeting and from `heardTerms`, not suggested again in that meeting; `LiveTermSuggester.reject`, IPC `rejectLiveTerm`). Close
   matches heard < 3 times ask "Heard “{heard}”: is it …?"; new words only get "Review after the meeting". Once context has been guessed (`heardTerms` exists), automatically
   added terms are appended to `heardTerms` (start of the "Bàn về …" part). The library does not change mid-meeting.
3. Clicking "Use" mid-meeting adds to **that meeting** only; it reaches the library later, through the queue (at a quiet time, not mid-meeting).
4. `llm.termHints` (post-meeting suggestions) is **on by default**: drops suggestions said < 2 times, and asks "Is this “{term}”, misheard?" for suggestions close to a term
   in the library (see "Term suggestions and the queue").

`app/terms.ts` (`TermService`: view = library + queue + ignore list; every edit returns a new view, error =
`{ ok: false }` with nothing written; if the glossary file is broken the view throws and edits return an error without a view), renderer `app/terms.ts`. On screen:
- **Waiting for review**: a spelling box + "Add" (`acceptTerm`: into the library and into `terms` of the meetings that suggested it) / "Don’t suggest again"
  (`dismissTerm` → `ignore`). Each term comes with a quote + a link to the source meeting.
- **Not suggested again (N)**: expand to "Suggest again" (`GlossaryRepo.unignore`).
Editing the library does **not** change existing meetings, except "Add" from the queue (into the meetings that suggested it, used on the next run).
Screenshot: `GOMNOTE_SCREENSHOT_VIEW=terms`.

**No term editing panel inside a meeting**: tried it, hard to use and hard to understand, users rarely add terms themselves. There is also no
"no tag yet" dialog when recording stops. Don't add one unless asked. Backend: glossary (`data/glossary.json`), `session.json.terms`,
pipeline, CLI `--topic/--terms`.

**Term suggestions during recording**. Logic in `domain/lang/live-terms.ts` (pure), orchestrated by `app/live-terms.ts`
(`LiveTermSuggester`), on/off via `live.termHints` (on by default). **No LLM** (RAM rule): runs in the main process on the segments
the worker sends (`LiveWorker` → `sendSegments`), at most once every 5s, and right when "My notes" is saved. Computed in the app, not in the worker:
the worker protocol stays the same, and Soniox real-time gets it too (but added terms only enter the context when the stream reconnects).
Compared with the library, this is where the feedback loop is blocked:
- **known**: a library term the meeting doesn't have yet, said ≥ 2 times (correctly spelled, or a layer 3 variant: counted with a `Lexicon` built from the whole library,
  for counting only), or typed in the notes once.
- **similar**: an unknown word close to a library term (`nearTerm`): suggests **the library's spelling** ("Heard “SoTalk”: is it SkyTalk?"), never
  the word whisper wrote. If that library term is already in the meeting, no suggestion (the prompt already has it and whisper still writes it wrong).
- **new** (only "Review after the meeting", never into the prompt: see "Rules from the measurements" below): `candidates()` (as in post-meeting suggestions), said ≥ 2 times in ≥ 2 sentences, **and with an uppercase letter after the first** (iPhone, GDPR, HR).
  Without the uppercase rule, across 3 real meetings almost all were ordinary English ("order", "offer", "Ok", "model"), which whisper already writes correctly,
  the prompt doesn't help, and there is no LLM to filter. With the rule: iPhone, SE, iPad, SIM / GDPR, OTP / QA, CV, HR, CSA, CPE. Names with only the first letter
  capitalized ("Mailchimp") are dropped: an accepted cost.
- Dropped: terms in `ignore`, and those "Dismiss"ed **in this meeting** (not written to `ignore`: a hasty click mid-meeting doesn't pollute forever).
Order: typed in notes → known → similar → new → count; at most 6, the recording screen shows 3 (the "Terms heard" card under the folder).
Costs 3–180ms per run (78–1052 segments, meetings from 17 minutes to ~1.5 hours).
"Use" = `RecordingSession.setTerms` (adds to the meeting's `terms`, by priority) → the worker's `LiveTerms` rereads within 2s → the next chunk
has it in the prompt. **Not into the library**. Changing the folder during recording doesn't change `terms`. On stop: **new** terms and new/similar suggestions
still on screen go to the queue (`session.json.termHints`, flag `live`; similar is stored by **the heard word** so the queue asks again
"Is this “{term}”, misheard?" and a yes makes it a layer 3 variant). Known ones don't (already in the library). The next pipeline run keeps `live` hints
(`mergeTermHints`, cli `run`), no overwrite.
Lab: `live.jsonl` has a line `{t:"prompt", at, prompt, used}` at the start and whenever the prompt changes (the measurements below use it).
Checked in the real app with audio-mock (a 29-minute meeting, whisper large-v3): after ~2 minutes the card shows iPhone ×4, SE ×2; on stop both go into
the queue. Clicking "Use" for real writes to `terms` (iPhone, SE). The recording screen redraws when suggestions change thanks to the `liveKey` key including suggestions; not
clicked through again in the real app since suggestions were added to the key.

**Measurement (gomnote-lab experiments #2, #3).** `cli live-terms` runs a transcript through the live suggestions like a person
clicking "Use" on everything (3 suggestions/30s; `simulateLiveTerms`). Lab: A = like the app (no layer 4), B = A + those terms **from the start**
(an upper bound for both benefit and harm; batch and near-live share `transcribeChunk`). There is no reference transcript for these 2 meetings (the only clip with
a reference produces no suggestions), so the layer 2 text diff A↔B was read, like the layer 1 A/B ([language-layers.md](language-layers.md)).
Result: **harmful**. Measured with **new** suggestions clickable via "Use" and no ≤ 4-character rule (the 2 rules in the next section come from this measurement).
- The 29-minute meeting (B adds 12 terms: device names and codes, abbreviations, content, campaign): whisper **copies the term
  list**: a device name → two or three device codes in a row (here X10A, X20B, X30);
  X10A 1 → 10 times, iPhone 24 → 21; B loses the whole first sentence and adds a made-up sentence "Cảm ơn
  các bạn đã theo dõi…" ("Thanks for watching…"). The device codes are exactly the words whisper was unsure of: fed back into the prompt, it repeats them.
- The 51-minute meeting (18 terms): "CSR" (correct, in the library) → "CSA" 6 times (CSA is a *new* suggestion taken from the transcript itself), "Chat" →
  "CSAT" (the same effect as in the layer 1 A/B), "xa" → "CSAT", "CP" → "CV". A few spots look better ("SOB" → "SOP"), not enough to make up for it.
- Terms already in the library and ordinary words (content, campaign, Review, headcount, iPad, SIM) change almost nothing.
Conclusion: **new** suggestions (taken from what whisper wrote) put into the prompt mid-meeting = a feedback loop; short abbreviations
pull in similar-sounding words (CSR→CSA, Chat→CSAT) even when they are library terms. No WER yet: needs a reference transcript for a stretch of the 29-minute meeting (minutes
0–10, the device codes) or of the 51-minute one to get numbers.

**Rules from the measurements.**
1. **New** suggestions have no "Use": only "Review after the meeting" (`LiveTermSuggester.later` → hidden for the meeting, into the queue on stop);
   `use` refuses (`usable(kind)` = known/similar). They still show, so the user sees them and because the post-meeting queue needs them.
2. Library terms of **≤ 4 characters** (after `termKey`, `SHORT_KEY`) are never suggested during recording (neither known nor as a similar target; nearTerm
   already skips < 5). After the meeting they still go into layer 3 if said often enough (`libraryTermsSaid`).
`simulateLiveTerms` follows these rules: new → "later". The "click everything" person only adds: 29-minute meeting content, campaign; 51-minute one Review, content,
headcount, campaign; a 69-minute one Review, content, Backend, Frontend (without the 2 rules above: 12–18 terms per meeting, mostly device codes and abbreviations).

**A meeting's terms**: each meeting keeps **its own term list** `session.json.terms` (already sorted by priority:
`orderTerms`, terms typed specifically for the meeting = 100 so they lead the whisper hint sentence). Later library edits do **not** change existing meetings
(reviewing an old meeting must show exactly the terms it used). Pipeline/live/CLI use `terms` directly; each entry in `summaries[]`
stores the `terms` of that run. A session without `terms` uses the `core` terms (`meetingTerms`). Search in the
list also matches terms. CLI for gomnote-lab: `--topic` = pick tags of the glossary file (plus `core`; with `--session` it replaces
the session's `terms`), `--terms` adds more.

## Glossary and starter sets

The glossary file has a `tags: [{name, label}]` entry; `name` (a slug without diacritics, "Khách hàng A" → `khach-hang-a`) is what `--topic` uses.
The app doesn't show tags.

**No seed glossary**: the only glossary is `~/Library/Application Support/gomnote/data/glossary.json`. Tag `core` ("Chung")
always exists in `GlossaryRepo.load` and cannot be deleted.
On first launch without that file: `GlossaryRepo.ensureStarter` copies `data/glossary.starter.json` (8 words every department uses: KPI,
deadline, target, budget, feedback, report, review, follow up; priority 58–70 < the 90 of user-added terms, to give way in the prompt
budget) into `core` **once**; if the file exists (even empty) it is left alone, so deleted terms don't come back. Why a starter set:
an empty glossary = no whisper prompt = losing the general gain of layer 1 (punctuation, see the A/B in [language-layers.md](language-layers.md)).
This 8-word set has not been measured on its own. `test/fixtures/glossary.json` is for tests only.
`adapters/storage/glossary.ts` (tested): keeps unknown fields (`_comment`), 1 line per term. The multi-file layering code (tombstone
`deleted`, entry `tags: []`) is for when `glossaryFiles` has > 1 file, which the app doesn't use. Terms added in the app have
priority 90. Folders have no color. There is no place yet to edit the lexicon directly in the app (only adding variants via "Is this “{term}”, misheard?", below).
Test mode (screenshot/selftest/mock) doesn't write the real glossary unless `GOMNOTE_HOME_DIR` is set.

## Term suggestions and the queue

Post-meeting term suggestions (`domain/lang/term-hints.ts`): **never add anything to the glossary on their own**; a wrong transcript would teach wrong words
(in the 29-minute meeting: "SoTalk" ×3, almost certainly a mishearing of "SkyTalk"). A separate `json` call after the summary (the LLM is still loaded, effort
medium), only on **candidates found by code**, not rereading the whole meeting: purely Latin words that cannot be a Vietnamese syllable without diacritics
(`maybeVietnamese`: "team", "set", "anh" are excluded) or uppercase ≤ 6 characters ("SEO"), said ≥ 2 times, not in the glossary or the meeting's `terms` (including
each word of a phrase) or the ignore list; at most 60, each word with 1–2 quoted sentences. No candidates = no call. The model picks ≤ 10, may join
phrases/fix case. Code checks again (`checkTerms`): a term must match **whole consecutive words** of a sentence (ignoring spaces/case;
"CSA thì" is not "CSAT"), not already in the glossary. Writes `session.json.termHints` (term, at, quote,
count = times said); a failed run keeps the old ones. **On by default**; turn off with `llm.termHints: false`. Real files: 19–60 candidates per meeting,
mixed with many common words ("Ok", "order", "free"): filtering those out is the model's job.

Tried with Qwen3.5-9B local (3 real meetings, read only): load 7.3 s, 32–42 s per meeting. About half the suggestions were worth adding (the
meeting with the most field-specific terms was best). Noise: device names said once (the model joins phrases from
words said ≥ 2 times, so the phrase slips past the candidate filter), common words whisper already writes correctly (approval, forecast, wait time), mishearings
("public wise"), and **"SoTalk" ×3 while the library already has "SkyTalk"**. Hence 3 rules:
1. `checkTerms` counts how often **the whole term the model returns** is said (whole words, several times in one sentence all count), drops it if < `MIN_HINT_COUNT` (2).
2. `nearTerm` (domain): a term close to a library term (compared by `termKey`, Levenshtein by the longer key: < 5 characters = never,
   because of CPA/CPE/CPC; 5–6 = 1; ≥ 7 = 2) → the queue item gets `like`, computed **at view time** against the current library (works for old suggestions, and for
   terms added to the library later). The app asks "Is this “SkyTalk”, misheard? [Yes, it’s SkyTalk]", and the "Add" button becomes "Add as a new term".
   Yes (`confirmVariant`, term-queue.ts) = adds a variant to **the user's lexicon** (the last lexicon file, `data/lexicon.json`;
   `LexiconRepo.addVariant`, a broken file is not overwritten, keeps `_comment`) so layer 3 fixes it from now on, adds the library term to `terms` of the
   meetings that suggested it (the next run fixes it too), and puts the misheard word into `ignore` (not suggested again). Users used to do
   this by hand ("OnBoring" is a variant of "onboarding" in a personal lexicon).
3. A word with Vietnamese diacritics never matches a term written without them when counting/checking: running with rules 1–2, the 29-minute meeting revealed
   **"DI" ×43 = the word "đi"** (counted on text with diacritics removed, like "rồi" = "ROI" in layer 3).
Running with rules 1–2: the 29-minute meeting is left with 4 suggestions (device names, the top two ×9 and ×8), no more device
names said once; "SoTalk" was not returned by the model this time (output differs between runs), so "Is this “{term}”, misheard?" is only covered by tests. Common words
(approval, forecast, transfer) and mishearings ("public wise") remain, for the user to dismiss ("Don’t suggest again" is permanent).
The queue (`app/term-queue.ts`) = `termHints` of all meetings merged by `termKey` (diacritics/case/spaces removed), minus those already in the glossary
or in `ignore`; `state.termQueue` is recomputed when meetings/glossary change. Settings → Terms: a spelling box +
"Add" (`acceptTerm` → `addTerm` + add to `terms` of the meetings that suggested it) / "Don’t suggest again" (`dismissTerm` → an `ignore` entry
in the glossary overlay, not suggested again); both remove the term from `termHints` of every meeting. The waiting count shows on the
"Terms" section; a meeting shows the line "N new terms … View".
