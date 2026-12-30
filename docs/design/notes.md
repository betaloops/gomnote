# Meeting notes

My notes, summary versions, transcript comparison, action items, playback, exporting recordings and PDF.

Design notes: how this part works, why, and the measurements so far.
"Not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## My notes

**My notes**: `notes.md` in the session folder (not in session.json: that file belongs to the recorder while recording), written atomically,
empty = delete the file, at most 200k characters (`writeMyNotes`, IPC `meetings:saveNotes`, does not emit `meetings` so the box being typed in is not redrawn). A save names the text the edit started from: if the file has another one by now (from
another computer, [sync.md](sync.md)), both edits are kept and the box shows the result. The text is markdown with bold and italic only.
The renderer saves after 700ms without typing, and when leaving the box/changing page/closing the window. The box is not rebuilt when the recording state changes (`patchLive` only
replaces `#liveTop`, the terms and the transcript; when the whole view is rebuilt, `keepNotes` puts back the same old element) so the cursor/Vietnamese input method is not lost.
After the meeting: in the menu of the first tab ("The first tab" below); while processing, the notes sit under the steps.

**Notes in the .md**: a `## Ghi chú của tôi` (My notes) section (verbatim) between the summary and `## Transcript`
(`NoteMeta.myNotes`). Not stored in note.json: `notes.md` is the source, and the .md is re-rendered from note.json + notes.md when the notes
are edited (`writeMyNotes` → `NoteRepo.rewriteMarkdown`), when ticking an action item / naming a speaker / switching version; notes edited while the notes are being created
are rendered into the .md by the CLI at the end of the run. `parseNoteMarkdown` ends the summary part at this heading.

**Notes in the summary prompt**: CLI `run --session` reads `notes.md` (`readUserNotes`; `--notes <file>`
can replace it) → `summarize({ userNotes })` → a `<my_notes>` block (≤ 8000 characters, `notesBlock`) at the end of the user message, **only** in the
write-up pass (the single API pass, pass 2 for local, the merge pass when split into parts; not in outline/per-part/missed topics), plus the `NOTES_RULE` rule in the
system prompt. Without notes the prompt is **identical** to the measured version (`summarySystem(tags, false)`). Rules: a point in the notes that the transcript
discusses must be in the write-up (timestamp from the transcript); an action item in the notes → "Action items"; names/numbers the user typed win over a transcript
mishearing when it is clearly the same thing; a point only in the notes gets "(theo ghi chú)" (per my notes), no timestamp. The app saves the notes before stopping /
creating / summarizing again. Notes are sent to the API together with the transcript (Settings says so).
**Measured** (sample meeting built with TTS voices): Qwen3.5-9B local (outline, no thinking), a 2.5-minute meeting +
3 lines of notes, one line only in the notes ("Báo sếp kế hoạch trước thứ 6", "tell the boss the plan before Friday"): that line was **lost 7/7 times** (4 times without thinking,
2 times with thinking, 3 times with a rewritten `NOTES_RULE`); "chỉ ghi điều có trong transcript" (only write what is in the transcript) of `SUMMARY_HEAD`/`outlineMessage`
won. With `NOTES_REMINDER` after `</my_notes>` (the last sentence the model reads, only when there are notes): **3/3** had
"Tôi · Báo sếp kế hoạch trước thứ 6 (theo ghi chú)" in Action items, other action items unchanged. Not measured again on the gomnote-lab sample set yet.

## The first tab

A finished meeting has two tabs: what is written (this one) and "Speakers". The first shows the summary or "My notes", and is a menu (`docMenu`, renderer/app/actions.ts)
of everything about the text: which of the two to show, the templates that fit the meeting ([summary-templates.md](summary-templates.md#templates-that-fit)), "Summarize again"
and "Recreate notes…". The ⋯ menu keeps what is about the meeting as a whole (copy, move, sync, log, Trash). The tab is named after what it shows: "My notes", "AI summary", or the
template once it is not General. From "Speakers", a click only comes back; the next one opens the menu.

The row of tabs stays in sight on scrolling. Once the title has scrolled away it shows small and faded in the top bar (`patchTopTitle`); a click on it goes back up.
How the notes were made ("✓ Notes created · N steps · time") is one quiet line at the end of the page.

## The transcript beside the summary

Once a meeting has a summary, that is what gets read; the transcript is there to check it. Three steps, from quick to whole:

- **The summary alone**: the transcript column is closed by default. Without a summary, and while recording, it is always open.
- **The peek** (`renderer/app/peek.ts`): with the column closed, resting on a timestamp of the summary for 0.3 s shows what was said there; a click keeps
  it open until a click elsewhere or Esc. It has the paragraph at the timestamp and two on each side, a third where those two say little (`passage.ts`):
  the model picks the timestamps, so they can be a little off. "Play this part" plays to the end of what is shown; closing the peek stops the sound, as nothing on
  the page could stop it any more.
- **The column**: the "Transcript" button at the end of the row of tabs. It is not a tab, because it is read beside any of them; and not next to Export, which acts
  on the whole meeting. ⌘F and "Open in transcript" open it too. All for that visit only (`S.txFor`):
  a meeting always opens on its summary alone.

**Which paragraph a timestamp means** (`indexAt`, `passage.ts`): the timestamp is a paragraph's start without its fraction, so the last one that starts before the end of that
second. Don't use a tolerance of half a second: on 7 sample notes it picked the paragraph before for 44 of 97 timestamps.

With the column open there is no peek: a click on a timestamp scrolls the column there. That scroll is our own (`glide`, player.ts), 140 ms from any distance,
as the browser's smooth scroll takes longer the farther it goes. Following the playback still uses the browser's.

## Playback and exporting recordings

Playing back a recording: a player bar at the bottom of the transcript card
(play/pause, seek, speed 1–2×, space bar). The segment being played is highlighted and auto-scrolled (following pauses for 4s after the user scrolls
manually); clicking a word = play from there; clicking a timestamp in the summary = play from the start of its paragraph (column closed: the peek, above). Highlights the whole segment + **the word being spoken** (CSS Custom
Highlight API, the segment's HTML is unchanged). Per-word times: `wt` in note.json = start time of each `/\S+/` token of the
**final** text; `domain/output/word-times.ts` aligns the raw ASR words (DTW / Soniox tokens, kept per id before layer 3) with the text after layer
3/4 by LCS on normalized words; a rewritten stretch ("cam pên" → "campaign") takes the time of the raw stretch it replaces. Parts split by speaker
keep their own words. Notes without `wt` estimate by text length. The 17-minute
sample file (small): 134/136 segments have `wt`; note.json 261 → 357 KB with `wt`. Files are served via the protocol `meeting-audio://local/<id>/<track>` (`electron/media.ts`,
with Range: without 206 Chromium cannot seek and does not know the Ogg file's duration). One `<audio>` per track (me + them play
together, the longest track leads, the other is pulled back when off by > 0.15 s); multi-part sessions are joined as in the pipeline
(`<track>.joined.opus`, via a temp file); imported sessions play `source.*`. **Mandatory technical rule #2** (CLAUDE.md): while recording, main returns 423
and the renderer closes the player; the player bar is locked with the reason.

Exporting a recording: Export menu → save dialog (default Downloads, name = meeting title) → CLI
`export-audio` in a child process (`adapters/audio/export.ts`): me + them decoded block by block at 16 kHz (Windows: 48), summed (clipped, not divided), temp WAV
→ `afconvert` AAC 48 kbps .m4a (opens in QuickTime; Ogg Opus does not); on Windows `audio-convert`, AAC 96 kbps, its encoder's lowest ([app.md](app.md#windows)). Imported meetings: the original file is copied as is. Written to a temp
file next to the target, then renamed. Measured: 69-minute meeting → 12 s, 25 MB. A file joined from several parts (`<track>.joined.opus`) is always written via a temp file
and reused if newer than every part (`sessionAudioFile`, adapters/recorder/join.ts), shared by the pipeline, the player and export.

## Exporting a PDF

Export menu → "Export PDF…" → a dialog with the parts to include → save dialog. For people who are not in the app, so it leaves out model names,
warnings, doubtful-word marks, terms and the folder. Made on the computer with Electron's `printToPDF`, no library; free ([ADR 0014](../decisions/0014-pro-server-side.md)).

- **Parts**: summary with action items (on), transcript (off), My notes (off). A part the meeting does not have is not offered; without a summary the
  transcript is on. The choice is **not remembered**: My notes are private and must be ticked each time. Always there: title, date, duration, and the
  participants **who have a name** (unnamed voices appear only in the transcript). The version being viewed is exported, ticks included.
- **"Tôi" → the profile's name** as speaker and as owner of an action item (the reader does not know who "Tôi" is), never inside a sentence. No name in
  the profile: "Tôi" stays and the dialog says so.
- **Timestamps** in the summary link to the segment in the transcript; without the transcript in the file they are left out. My notes are printed as typed, with their bold, italic and bullets.
- **Transcript**: one running paragraph per turn, a time again after 60 s. Not one paragraph per segment: that adds pages and breaks sentences up.
- **Content and look are separate** (`domain/output/pdf.ts`): `pdfDoc` = what is in it, `PdfTemplate` = paper, margins, font size, accent, logo, header,
  footer, as plain data. There is one template, `defaultPdfTemplate`, with no logo and "Created with <website>" + page number in the footer. The title and the headings are in capitals (CSS only, the text itself is unchanged).
- `electron/main/pdf.ts` prints the page in a hidden window without scripts, from a temp file deleted afterwards (a `data:` URL has a size limit), and
  writes beside the target, then renames.
- **Font**: Helvetica Neue / Segoe UI / Arial. Not `-apple-system`: with it, macOS viewers showed another font with misplaced Vietnamese marks.
- Measured (M1): summary only 1–6 pages, ~0.1 s; 69 minutes with transcript 33 pages, 0.3 s; 155 minutes 59 pages, 1.2 MB, 0.4 s.

Next, not built: **the user's own PDF templates** (logo, header and footer with placeholders, accent, font, paper, parts on by default; several templates, picked in
the dialog, with a preview). Fields only, no free HTML/CSS. Called "PDF template" so as not to be mixed up with summary templates. The logo is
copied into the app's data as PNG/JPG and enters the page as a `data:` URL (its CSP loads nothing else). Not planned yet: several meetings at once, Word, a CLI command.

## Action items

- The person who takes an item comes first, in brackets: `- [ ] (Minh) Gửi lại báo giá [00:12:34]` (written by `renderNote`,
  domain/summarize/note.ts). Reason: the eye runs down the list looking for its own name, which a name run into the sentence hides.
  Several people on one item: `(Lan, Nam)`.
- `src/domain/output/todos.ts` ticks "Action items": clicking in the app → `- [x]` written to note.json and the .md. "Summarize again" keeps
  the tick for action items with the same content (ignoring timestamp/punctuation/case); an action item that is reworded loses its tick and the note gets a warning
  "kept k/n". The tick is sent with the item's text: if lines moved meanwhile, the item with that text is ticked.

  Filter by person: chips "All" (default, reset when switching meeting) / each name / "Unassigned",
  renderer only (`todoOwner`), nothing written to disk. The name is read from the brackets; a note written without them (and the
  lines restored from part notes, which carry the name in the text) falls back to: the meeting's speaker names, saved voices, "Tôi" (Me), or a capitalized word at the start of
  an action item that the notes also capitalize mid-sentence ("Nam cho…" when there is "…với Nam"); no further guessing ("Kiểm tra…" looks like "Tùng kiểm…").
  Settings → Profile: `profile.name` in `config.json` (signed in: the account's name, [pro.md](pro.md#profile)); the app shows this name instead of "Tôi" in action items (does not change the .md/note.json).

## Editing the summary

The list of action items can miss some or have too many, so the user corrects it: line by line, action items and points alike
(`domain/output/summary-edit.ts`, pure; window: `renderer/app/line-edit.ts`; IPC `meetings:editSummary`, `meetings:undoSummary`).

- **Click the words** to edit in place (pointed at, they are shaded like the title): Enter or leaving the field saves, Escape does not. Emptied = deleted. Selecting text to copy does not open the editor.
  Only the box ticks an item. **Grip before the line** → menu: Edit, Add a line below, Turn into an action item / a plain point, Delete. "Add an action item" ends the list
  (hidden while filtering by person: the new item has no owner yet).
- **Headings** are edited the same way, by a click, as plain text (edit `heading`). Emptied: the old words stay. A section goes when its last line goes.
  The app finds the action items by the words of their heading; renamed, by what is under it: the first heading with an action item or the line for an empty list
  (`todoHeading`; the window has its own copy, `renderer/app/todo-heading.ts`, a test compares the two). The filter, the count and "Add an action item" stay.
- Bold and italic: [below](#bold-and-italic). Tab and Shift+Tab: [Bullets](#bullets).
- Timestamps are not edited and stay at the end of the line. "Tôi" is shown and edited as the profile's name, saved as "Tôi".
- Turned into a plain point: goes below the point nearest in time, else to the last group. Turned into an action item: last in the list.
- What is under a line explains it, so it goes along when the line is deleted or turned into the other kind ("Undo" says how many). "Add a line below" a line that has
  others under it adds the first of those.
- Delete and turning a line show "Undo" for 8 s: main keeps the summary from before the last edit and puts it back only if nothing changed since.
- **An edit names its line by number and by its whole text** (`was`; the tick does not count). Lines moved meanwhile: the only line with that text. None or
  several: an error, and the editor stays open with what was typed. Never another line.
- **`edited: true` on the version**: "Summarize again" / "Recreate notes" with the same model and template add a version beside it instead of replacing it, and the
  new one says the edited one is still there. Edits are not carried into the new summary: matching reworded lines would guess.
- Allowed while the meeting is processed again: the pipeline reads the versions only when it writes.
- Notes from before note.json (only a .md): not editable (`canEdit`).
- Window: what is typed is in `S.lineEdit`, and the page is not redrawn by itself while the editor is open. After leaving the editor by a click, the page is redrawn only
  once the button is up (`afterPress`): redrawing between press and release loses that click.
- Checked in the real window with real mouse and key events (Chrome DevTools protocol). Vietnamese typing was tried as the
  two kinds of input method send it: composed text, and letters taken away with Backspace and typed again. Not tried: a real input method.

Not built: a "Maybe an action item" group for what the model is unsure about.

### Dragging a line

Dragging the grip moves the line (`renderer/app/line-drag.ts`, edit `move`); a press that moves less than 4 px is still a click for the menu.

- Dropped next to a line, it takes the kind of that place: among the action items it becomes one, among points it becomes a point (its tick goes). Lines indented under it go along.
- A section left empty goes with its heading; an empty action list says "Không có việc cụ thể." and takes a dropped line. "Undo" shows for 8 s and names the section if it changed.
- Escape, a release outside the summary, or leaving the window: nothing moves. Near the top or bottom edge the page scrolls.
- Pointer events, not HTML drag and drop: the same button is also a click, and the page is not redrawn while dragging (`renderMain`), so progress or sync cannot take the line away.
- Mouse only; there is no keyboard way to reorder yet.
- Lines of "My notes" are dragged the same way (`S.lineDrag.what`), one line at a time.

## Bold and italic

In a line of the summary and in "My notes": select words, then the small bar above them or ⌘B / ⌘I (Ctrl on Windows). In the summary this also works
without opening the line first. No underline: markdown has none, and `<u>` shows as text in many programs.

- Stored as `**bold**`, `*italic*`, `***both***`. The same pattern reads them in the window (`renderer/app/marks.ts`) and in `src/` (`domain/output/marks.ts`:
  PDF, prompts); a test compares the two.
- **Text from before**: a single `*` counts only around whole words, so "2*3*4" and "* point" stay as typed. `**word**` typed by hand is bold when the text is shown again.
- Markdown cannot make half a word italic: the whole word becomes italic when saved.
- **The marks are left out of every prompt** (`plainMarks`: notes, live context, terms, the line asked about): what was measured had none, and a small model may copy them.
  Taking an answer of "AI on one line" gives the line without marks.
- The editor (`renderer/app/rich.ts`) is a `contenteditable` element; the browser does the typing, bold and italic. Nothing changes the page while an input method composes a
  word (`S.composing` also holds back redraws). Pasted text comes in as plain words, except what was copied from an editor here.

## My notes, line by line

One field, each Enter a line, not one field per line as in the summary: during a meeting the user types fast, pastes and selects several lines (`renderer/app/notes-edit.ts`).

- Written straight on the page, with no surface or border ([Look](app.md#look)). Where to write is said by "Write here: …" while it is empty, and opening its tab puts the
  cursor in it. The editor takes all the height of the window that is left.
  What the notes are for and whether they are saved is one quiet row (`notesFoot`) that stays at the bottom of the window, also on scrolling; terms heard, the template and
  how the notes were made come between and scroll with the page.
  The tab names the field, so there the heading is hidden.
- The grip shows before the line under the mouse (not on an empty line): drag to move, click for "Add to the action items" (when there is a summary) and "Delete".
  Adding keeps the line in the notes: a new summary is made from them.
- No headings or "/" menu. A new line starts plain, also after a bold one; after a bullet it is a bullet.
- Paste, move, delete and undo make a new text and draw the lines again; the browser cannot undo that, so undo is ours (`S.notesUndo`): 200 steps, what is typed
  within 2 s is one step.
- Measured (M1): 2000 lines, 22 ms per letter.

## Bullets

Tab and Shift+Tab, in both.

**My notes** (`renderer/app/bullets.ts`, pure; keys in `notes-edit.ts`): Tab turns a line into a bullet, then takes it one level deeper; Shift+Tab goes back, at last to a plain line.

- Stored as `- `, two spaces before it for each level, at most 5 levels. `* ` and `• ` typed or pasted are bullets too and stay as written. "- " typed at the start of a line is one from then on.
- A bullet is at most one level below the line above it (markdown knows no more). The bullets under a line go along. Several lines selected: all of them.
- Enter goes on with a bullet of the same level; on an empty one it goes a level up, then ends the list. Backspace before the first word makes the line plain.
- On the page the "- " is not among the words: it is in `data-bullet` of the line's element. The browser copies that on Enter, and an input method never meets it.
- Tab does not leave the field any more: Escape does.
- Printed as bullets in the PDF. Copied to another program, the "- " goes along.
- Dragging moves one line, not the ones under it.

**Summary** (`indentLine` in `line-edit.ts`; `sub` of an edit): every line is a bullet already. While a line is edited, Tab puts it under the line above, Shift+Tab takes it back.

- Two levels, as the page and the PDF show. The first line of a list has nothing to go under: Tab does nothing.
- Saved together with the words, so Escape takes back both. The page is not redrawn, the cursor stays. New lines and action items too.
- Checked in the real window with real key events, also after a composed word. Not tried: a real input method.

## AI on one line

Two more items in the grip's menu: **Check against the transcript** and **Make it shorter** (`domain/summarize/line.ts`, prompts in `domain/prompts/line.ts`,
`app/line-ask.ts`; window: `renderer/app/line-ask.ts`; IPC `meetings:askLine`, `meetings:cancelAskLine`). The LLM is the one chosen in Settings.

- **It only proposes.** The answer is a card below the line, old and new words in one row. "Use this" sends an ordinary edit (above), with "Undo"; nothing changes before that.
- Answers of a check: matches; a correction; "may not be a task" (→ plain point); "not found in the transcript" (→ delete); no clear answer.
- **A correction, or "not a task", needs a sentence of the transcript.** The model gives times, code looks them up in what it was given to read and shows the sentence as the
  transcript has it. No such sentence = "no clear answer", the proposal is not shown. For "not a task" the sentences at the line's own time will do.
- The reason of "matches" is not shown: Qwen3.5-9B argued against its own verdict there.
- An owner the model leaves out (or a pronoun) keeps the line's. A line without a time gets that of its sentence. A shorter version that lost a number says which.
- A line under another one is sent with the words of that one, only to say what it is about.
- **What is sent**: the line, "My notes" and the transcript, up to 24,000 characters (~25 minutes). A longer meeting: the sentences around the line's times, then those that share
  its rarest words anywhere in the meeting, because a date agreed early may be changed late. The card then says that only parts were read. "Make it shorter" sends the line alone.
- One question at a time; a new one ends the one before. A tick, or a line moved, does not lose the card; other changes to the line take it away.
- **Local model**: runs under the app, loaded for each question and unloaded after it, through the RAM gate. Not while notes are being made, nor while whisper transcribes a
  recording; the processing queue waits for it. A recording that starts stops it first (the near-live worker would otherwise find the RAM taken and pause for 10 minutes).
- Measured on M1 with Qwen3.5-9B, a made-up 7-minute meeting: loading 4–25 s, then 5–11 s a check, 1–3 s to shorten. 6 of 7 checks as expected (deadline changed later, wrong
  owner, amount changed, never said, a spelling the transcript has wrong left alone); the miss was a report taken for a task. The "not a task" rule was reworded for it:
  4 of 6 as expected on a second set, that case included. The other two: a right task got a needless correction, and a "not a task" came without a sentence, which is why the
  line's own time now counts (not run again with the model). **Too few cases to call it a score**; long real meetings and the API models are not measured.

## Note versions and comparison

- Note versions: "Summarize again" with a different LLM model or summary template **keeps the old version**, both summary and
  transcript (layer 4 and a re-transcription make the transcripts differ). note.json: `summaries[]` = one version per run
  (`id`, `llmModel`, `createdAt`, `summary` | null, `title`, `segments`, `speakers`, `asrModel`, `warnings`, `layers`, `clips`)
  + `activeSummary`; the root fields are **a copy of the version being viewed**, so code that only reads the root still works (`domain/output/markdown.ts`:
  `summaryVersions`, `addSummaryVersion`, `selectSummaryVersion`, `updateShown`). One version per **(model, summary template)** pair, not counting those the user edited (the same pair replaces it,
  [summary-templates.md](summary-templates.md));
  a run that produced no summary becomes a "no summary" version, kept only when it is the newest. Each version's voice samples are in
  `<note>.voices/<id>/`; when a version is replaced, its voice samples are deleted.
  App: one line under the tabs when there are ≥ 2 versions: how many, and the one shown; its menu lists them all, newest first, with when each was made. Picking a version → note.json, .md and `autoTitle` follow it (the choice is saved). Ticking action items, editing lines
  and naming speakers only change the version being viewed (other versions are other runs; "Người mới N" (new person N) may be a different person).

  **Summarize again / Recreate notes**. Summarize again does not re-transcribe the recording (slow).
  Both are in the menu of the first tab. "Summarize again" (IPC `meetings:resummarize`, queue mode `summary`, CLI `run --session --summary-only`,
  `resummarizePipeline` in pipeline/runner.ts): the transcript **of the version being viewed** (`shownTranscript`) → LLM phase → FINISH; no ASR,
  no speaker separation, no layer 3. Layer 4 runs only when that transcript has not been refined (`layers.refine` false, e.g. made when there was no
  LLM). My notes, folder terms (prompt context) and the profile are read as they are now; the version's `terms` follow the source version. The result is a
  new version like a full run (same model replaces it), copying transcript + speakers, `clips` = the source version's voice sample folder
  (shared: a replaced version deletes voice samples only when no version still uses them). `wt` is rebuilt into raw words and realigned after layer 4.
  No dataset is written. The first notes of a stopped meeting go through the same IPC in mode `normal`, which keeps the live transcript (`firstNotes`; `fresh` after a failure). "Recreate notes" (IPC `meetings:process`, mode `fresh`, `--no-live`) re-transcribes everything and then runs the whole pipeline. The "No summary yet" card uses
  "Summarize again". Measured: note with 46 segments, `--no-llm`, 0.3 s (LLM time not counted).

  Transcript comparison: a "Compare" button in the transcript column (when ≥ 2 versions have their own transcript; the other version is
  picked in a menu like the one above) →
  `domain/output/diff.ts`: word diff (Myers O(ND), linear memory; 12k words with 30% different < 1 s), the whole meeting as 1 word sequence because ids and segment
  boundaries differ between runs. The comparison ignores case and punctuation at word edges, and **does** distinguish Vietnamese diacritics.
  Computed in main (`meetings:compare`), the renderer only highlights: yellow = the viewed version differs, a bar = only the other version has it, tooltip = what the other version says;
  ↑/↓ jump between differences. While comparing, the doubtful-word underline is off. Measured: whisper small vs large-v3 on 90 s: 43 places / 22% of words.
