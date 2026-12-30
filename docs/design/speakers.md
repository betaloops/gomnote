# Speakers

Speaker separation by voice (CAM++), the voice library, provisional names while recording, names from the call app.

Design notes: how this part works, why, and the measurements we have.
"Not measured yet" / "not tried yet" marks open work. Settled decisions: [../decisions/](../decisions/).

## Clustering and the voice library

- `src/{domain,adapters}/speaker/` speakers: `fbank.ts` (Kaldi-style 80 log-mel, pure), `embed.ts` (CAM++ 3D-Speaker,
  Apache-2.0, sherpa-onnx's ONNX, 192 dimensions), `cluster.ts` (centroid clustering, cosine threshold 0.65, see below; clusters < 8 s merge into
  the nearest cluster), `diarize.ts` (1.5 s/0.75 s windows inside VAD regions → embed → cluster → match voices → each segment takes the speaker
  with the most overlap; writes preview samples `<note>.voices/S<n>.wav`), `voices.ts` (`voices.json` 0600: name + centroid,
  no audio; 1–1 matching with threshold 0.7). Runs after ASR (whisper already unloaded), before the LLM; on error only a warning, no
  transcript lost. Not run on the `me` track (always "Me"). An unnamed voice = the fixed label "Người mới N" ("Speaker N" in [English notes](language-layers.md#summary-language)); the user names it in
  the app → `nameSpeaker` (app/meetings.ts) saves the voice (same name merges, weighted by seconds, at most 120 s per meeting),
  replaces the label in note.json, the summary and the .md. **Automatic matches are not written back to the voice library** (one wrong match cannot drag
  a voice off). Voice samples are not played while recording (rule #2). Voiceprints are biometric data: they never go into the dataset, and
  leave the computer only encrypted, once the user turns [sync](sync.md) on.
  **Colour**: one per person, `.tone0…7` in `app.css`. It sets `--avatar`, so every avatar reading that variable takes it (the tint is stronger in dark mode,
  `--tone-a`, where a pale tint on a dark card is hard to tell apart). In a transcript there is no avatar: a paragraph is a bubble (`--bubble`) under the speaker's name (`--name`),
  each pair picked by hand for light and dark. The bubbles are quiet and all of one lightness, the names deep: the name tells people apart, the bubble only groups what they said.
  Bubbles twice as strong, with text in the full text colour, were tiring over a long read: the text is `--tx-text`, a step softer.
  Plain text with only the name in colour was tried and dropped: the bubbles are what shows who is speaking at a glance.
  Tried and dropped: one hue at different strengths for both, which is too bright to read through when strong and washed out when thin.
  The colour comes from the speaker's place in the note's
  speaker list, so it is the same through the meeting and two of its speakers share one only from the ninth on; neighbours in the list get hues far apart (`TONE_ORDER`, `transcript.ts`).
  `me` is always green, a track with nobody identified stays grey,
  and live names from saved voices (no list yet) take colours in the order they are recognized. In Contacts the colour comes from the voice id,
  so it stays when the person is renamed or the list is reordered — a transcript and Contacts therefore do not show the same person in the same colour.
  **Contacts**: the list of saved voices sits in the sidebar, right below Home
  (`renderer/app/contacts.ts`). Each voice is one person: edit **name** and **job title** in place (`title` in `voices.json`, not
  required). One line per person (avatar, name, title, delete); the fields read as text until pointed at. No list of the person's meetings. Search ignores case and Vietnamese marks. Clicking the avatar plays
  the voice (again = stop) and says which meeting it is from: the sample of the newest meeting whose viewed version has this `voiceId`
  (`voiceClip`, looked up on the click, so opening Contacts reads no notes). Contacts stores no audio of its own: once those meetings are deleted there
  is nothing to play. Locked while recording (rule #2). Renaming: no clash with another person's name (case-insensitive, because `enroll` merges by name) and **also replaces the old
  name in the notes** that have that voice (`renameContactInNotes`: labels, summary, .md, like `nameSpeaker`), except meetings being recorded/
  processed. The centroid does not change. The job title shows in Contacts and the "Speakers" tab; not yet put into the LLM prompt.
  Measured on the 17-minute sample file: 3 stable speakers with thresholds 0.55–0.7; clustering each half separately then comparing: same person 0.90–0.97,
  different people ≤ 0.56; the second half produces all 3 names by itself (0.90–0.96). Embed ~19 ms/window, the whole step ~25 s for 17 minutes.
  A whisper segment containing 2 speakers is cut by per-word timestamps (DTW, `Segment.words`, which only lives from ASR to this step; after that
  it becomes `wt` on the last word, see the player in [notes.md](notes.md)): each word takes the window with the nearest center; a part < 1.5 s or < 2 words or not covered by any window merges into the
  neighboring part (`splitBySpeaker`). Split parts get id `<id>.N`; the dataset `raw` is written after this step so every stage shares the ids.
  Sample file: 6 cuts, re-embedding each part matches (0.63–0.94 with the assigned speaker, ≤ 0.45 with others); a 1 s threshold
  adds 2 more cuts of ~1 s at segment starts, wrong/ambiguous (the first word of a segment gets an early timestamp).
  Limits: a turn < 1.5 s ("dạ" (a short "yes") interjected) still goes with the neighboring speaker; a VAD region < 1 s gets no window.

  **Provisional names while recording, from saved voices** (`adapters/speaker/live.ts`): the live worker (whisper and
  Soniox alike) keeps 300 s of audio + Silero probabilities for the `them` track (`AudioRing`); each live segment → VAD regions in the segment →
  1.5 s windows (at most 24) → CAM++ → average → compared to `voices.json` **one segment at a time, no clustering** (clustering needs the whole
  meeting, labels would jump between chunks) → only recognizes people who already have a voice; everyone else stays "Them" until the meeting ends. The name goes into
  `Segment.hint`, sent only to the app (like layer 3), **not** into `live.jsonl`, the note or the voice library; the app shows a "by voice" label
  (tooltip with % similarity). The voice library is read-only, reloaded when the file changes. Threshold `speakers.live`: cosine ≥ 0.62 **and** ahead of the second voice
  by ≥ 0.15, segment with ≥ 1 s of speech. Measured on 3 meetings (ground truth = names after the meeting; voices saved from other meetings): 465/742 segments
  named (77% of speech time), 0 wrong; segments from a person **without** a saved voice (that voice removed from the library) misassigned 3/390 (0.8%).
  0.6 + 0.1 gives 6.4% misassigned (a voice saved from only 22 s pulls in other people). A 4-minute clip through the real worker: 29/41 segments named, all 29 correct;
  the 12 unnamed are sentences < 1–2 s or with 2 speakers. The CAM++ model loads only when the library has voices; it does not go through the RAM gate (28 MB, CPU).
  `live.log` on stop: `speaker names: K/N segment(s) named (name count)`.

  **Clustering threshold 0.65, not 0.6.** Seen at 0.6: speaker B (no saved voice) was named as speaker A both live and after the meeting;
  two similar voices. Cause: a 51-minute meeting clustered at 0.6 merged A 528 s + B 440 s into one cluster (the two people's
  centers are 0.63 similar), that cluster was named A → the saved voice is the average of both, and B matches it at 0.84.
  In another meeting, embedding each sentence ≥ 3 s and comparing to the two groups' centers: 96/96 separated correctly. Re-measuring clustering on
  6 meetings (0.6 / 0.65 / 0.7 / 0.75): 0.65 separates both meetings with A + B; 2 meetings unchanged; 1 meeting gets 1 extra 138 s cluster
  split off a cluster that was a weak match anyway (0.73); 1 meeting renames a small cluster between two saved voices that are 0.78 similar. From 0.7 on it starts
  tearing one meeting into many 12–30 s clusters. **A voice saved from a cluster mixing 2 people cannot fix itself**: delete that voice, then name
  it again from a clean cluster (naming with the same name only blends more into the old center). Not built yet: a warning when naming a cluster that looks like it mixes
  2 people.

## Speaker names from the call app

Combine names from the call app (Yogurt-style: read the Accessibility tree to see which participant tile has its speaking indicator lit) with
the voice (CAM++). Each source does what it is good at: the call app gives a name right away, the voice gives the right name in the long run.

1. **Near-live:** a native helper reads "who is speaking" → `speaking.jsonl` in the session folder, timestamps on the same clock as
 the recorder's `ms`. A near-live segment takes that name, shown as a **provisional name** (marked "via Teams"). No model loaded.
2. **After the meeting:** naming order for each CAM++ cluster: voice already in the library → suggestion from the call app by **majority of overlapping
 time across the whole cluster** (not per sentence) → "Người mới N" (New person N).
3. **User corrections** (per cluster, and later per sentence) are the **only** source written to the voice library. Learn only from sentences
 long enough (~≥ 3 s of speech); short sentences only fix the label.
4. **Reprocessing:** rerun with the learned voice library; manual sentence corrections are stored separately by time range (segment ids change on every
 run) and always win over the machine.

Rule: names from the call app **never go into the voice library automatically**. A confirmed voice that contradicts the call app → the voice wins
(the call app is systematically wrong: indicator lag, screen sharing covering tiles, a shared meeting room on one machine = one name). Missing
Accessibility permission or nothing readable → only the provisional name/suggestion is lost, everything else still runs.

Roadmap: (1) spike `speaker-probe` (Swift, reads Teams' AX, logs a timeline, measures lag/accuracy; go/no-go; lives in the
private lab repo)
→ (2) `speaking.jsonl` + near-live provisional names + per-cluster suggestions → (3) per-sentence corrections + learning + keeping manual corrections on recreate.
Done: near-live provisional names from **saved voices** (`adapters/speaker/live.ts`, `Segment.hint.source = "voice"`).
When adding names from the call app: share `hint` (new source), saved voices win over the call app as per the rule above.
