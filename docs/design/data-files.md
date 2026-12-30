# Data files

Zod schemas, reads/writes through repos, broken files are never overwritten.

Design notes: how this part works, why, and the measurements so far.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Schemas and read/write rules

- `src/core/schema/` — every data file is read through zod: `config.ts` (a schema with every field of `Config`, cannot drift: drift is a compile error;
  `CONFIG_FIXES` = fixes for fields whose meaning changed, run on every read; currently empty), `session.ts` / `note.ts` (**loose** objects: unknown fields are kept when writing back; note.json must have at least 1 entry in `summaries`;
  `version` > what this build knows → "newer version" error; `*_MIGRATIONS` by version, currently empty). A broken file = `DataFileError` naming the field.
  Changing the structure of session.json/note.json: add it to the schema + type (`core/data.ts`), and if old readers cannot understand it on their own, bump the version + add a migration with a test.
  Diagnostic-only fields (`app`, `warnings`, `align`) get defaults when missing: `SessionRepo.list` skips broken files, so a schema that is too strict = a meeting missing from the list.
  `folders.ts`, `voices.ts`, `glossary.ts` (glossary + lexicon, including the seed; hand-editable, so errors name the field; loose to keep `_comment`).
  **A file the app writes back but cannot read is never overwritten**: broken folders.json → the app shows no folders,
  editing folders reports an error instead of saving over it; broken voices.json → voice matching runs as if the library is empty, naming/deleting voices reports an error
  (`VoiceRepo.loadForWrite`). A single broken folder (bad id, no name) is skipped.
  [Sync](sync.md) reads and writes these files whole (`root` / `saveRoot` of each repo) and does not send one with a broken entry: skipped, it would look deleted.
  Not yet behind a schema: `app-state.json` (prefs, broken = defaults), `secrets.json` (`app/settings.ts`).

## Meeting identity: `id` and `uid`

- `id` = the folder name in `recordings/` (`YYYY-MM-DD-HHmm[-n]`). Addresses the meeting on this machine (app, CLI, note file name). Two machines
  recording in the same minute produce the same `id`.
- `uid` = a random UUID, given when the session is created (recording, import) and never changed. Anything that refers to a meeting from outside its
  folder or across machines (a search index, sync, sharing) must use `uid`. Sessions without one get it at app start (`SessionRepo.addMissingUids`),
  so it is optional in the schema; an invalid one is dropped rather than hiding the meeting.

`recordedOn` (`{ id, name }`) = the computer that has the recording, on a meeting that came from another one through [sync](sync.md); absent where it was
recorded. `localOnly` = "Keep only on this computer". The app home also has `sync/`: what this computer last synced, safe to delete (the next sync compares everything again).

## Note file names

- A meeting: `<id>.md`, from the app and from `run --session` alike. When session.json already names a note that is there, `run --session` writes to that
  one (`NoteRepo.pathForSession`): a new run is a version of the meeting's note, never a second file.
- A CLI run without a session and without `-o`: `<YYYY-MM-DD-HHmm>-<file name>.md`. That is not unique (same minute, and the file is often `me`), so the name is
  claimed when the run starts and a taken one gets `-2`, `-3`… (`NoteRepo.claimPath`; a failed run gives it back). Dataset folders are numbered the same way.

## Paths in session.json

`session.json.note` is the path to the notes **relative to the session folder** (by default `../../notes/<id>.md`, so the app home can be copied to another
machine or user). Not relative to the notes folder: that folder can be moved on its own (`paths.outputDir`, `GOMNOTE_OUTPUT_DIR`) and the note must still be found. Only `readSession`/`writeSession` (`adapters/storage/sessions.ts`) know the stored
form; in memory `note` is absolute. Absolute paths on disk are still read, and become relative at the next write.
Other readers of session.json (the lab) must resolve it against the session folder.

If the notes folder is moved relative to `recordings/`, that path breaks: at startup the app calls `relinkNotes` (`app/meetings.ts`), which points it to the file with the same name in the current
`paths.outputDir`. `sources` in note.json keeps the audio paths at creation time: only for display in the .md, nothing reads them back.
