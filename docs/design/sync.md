# Sync between a user's computers

**Built:** all of the first version, in use on two real computers. Load-tested on Cloudflare ([Building it](#building-it)). A Pro feature (`FeatureId` `sync`) on the framework in [pro.md](pro.md): account, entitlements, D1 + R2,
private content the server cannot read.

The first version syncs the computers of **one person**. Sharing comes later. What is shared will be readable by the server; everything else stays
encrypted ([Prepared for sharing](#prepared-for-sharing)).

Three rules decide everything below:

1. Every computer has a full copy and works offline. The server passes encrypted changes along.
2. Two edits of the same thing never silently lose text the user typed.
3. Only the user, in the app (Delete, "Keep only on this computer"), removes anything from another computer.

## What syncs

| Syncs | Stays on the computer |
|---|---|
| transcripts and summaries, every version | recordings, voice samples (`<note>.voices/`) |
| My notes, action item ticks, speaker names | sign-in, models, all other settings |
| title, folder, template, terms, context of a meeting | term suggestions waiting for review, warnings, logs, processing steps |
| API keys, only if the user turns that on ([API keys](#api-keys)) | |
| folders, term library, transcription fixes, summary templates | the `.md` files: each computer writes its own from the synced data |
| contacts, with their voice data | near-live transcript, dataset |

- The name and "About you and your work" already sync with the account ([pro.md](pro.md#profile)).
- A meeting is sent once its notes exist. Before that (recording, processing, failed) it is only on the computer that recorded it. Notes without a
  `.note.json` (only an `.md`) are not sent.
- On another computer the user can read, edit, tick, name speakers and summarize again. Playback, exporting the recording and "Recreate notes" need the
  recording: disabled there, with "The recording is on <computer>".
- A meeting marked "Keep only on this computer" is never sent.
- `sources` in note.json holds local paths, which can contain the user's name: never sent.

### Choosing what syncs

Settings → Sync → "What syncs" lists it all, with a switch where there is a choice. The dialog that turns sync on has the same list, so the choice can be made before
anything is sent.

| Row | Parts ([Objects](#objects)) | |
|---|---|---|
| Meetings | `info`, `summary`, `transcript`, `folders` | always; one meeting stays here with "Keep only on this computer" |
| My notes | `mine` | switch |
| Terms | `terms`, `fixes` | switch |
| Summary templates | `templates` | switch |
| Contacts and voices | `voices/<model>`, and `voice` of every meeting: just as biometric | switch |
| API keys | `keys` | switch, off by default |
| Recordings | none: sync has no part for audio | a disabled switch, "Never synced" |

- The choice is per computer (config `sync`, all on by default except API keys), like turning sync off. Off = neither sent nor fetched here. Other computers go on.
- What was sent before stays on the server, and the pane says so: only "Synced data" → "Delete…" removes it.
- Speaker names are part of the summary, so they sync with contacts off too; only the voice stays here.
- Checked again right before each part is sent, so a switch turned off during a pass, or before a lost answer is retried, holds from the next part on.
- A part left out keeps its revision and its merge base. Turned on again, it is fetched and merged as after a long time offline, and every meeting is compared
  once, because edits made meanwhile are in no signature (`leftOut` in `state.json` tells that this is needed).
- A meeting deleted on another computer goes to the Trash here too, with "My notes" that were left out. Edits elsewhere to a part left out here do not stop a deletion here.

## What the user sees

**Turning it on.** After sign-in, if the account has the feature, the app asks once (not while recording). The dialog lists what is sent, with
the switches of ["Choosing what syncs"](#choosing-what-syncs), that recordings stay, that voice data (biometric) is included, and that we cannot read any of it. "Not now" sends nothing; it can be turned on later in Settings → Sync.

- **First computer:** the app makes a recovery code. The user copies it or saves it to a file and confirms before anything is sent. The dialog says that
  without the code and without a computer that is already set up, nobody can recover what is on the server. If the answer to the confirmation is
  lost, trying again finds the keys already there, opened by the same code.
- **Next computer:** the app asks for the code. It can be read on a computer that is already set up: Settings → Sync → "Recovery code".
- **New code:** "Make a new code" in the same dialog, for when someone else may have seen the old one. It counts once the user has confirmed that they saved it. Computers that
  are set up go on and show the new code, also when it was made on another one.
- Approving a new computer from one already set up, by comparing a short code on both, comes later. The recovery code stays needed for when no computer is left.
- **Code lost, no computer left:** "Start over" deletes the synced data on the server and makes a new code. Files on computers stay.

**Where.** Settings → Sync, a pane of its own, only in builds with a server. Without Pro it shows the lock, also on its [menu entry](pro.md#the-lock).
Below the lock are the sections it would have (computers, what syncs, recovery code, recently deleted, synced data), dimmed and `inert`, so that people see what they
would get. After Pro has ended, what still works stays usable: the list of computers while sync is on, and "Synced data" → "Delete…".

**Status.** In that pane, on this computer's line: synced, syncing (12/230), not synced with the reason. Known here, so also offline. A meeting with unsent edits has a small mark. No
sound and no pop-up.

The sidebar has the same below the [profile button](app.md#profile-button), in one row with the version of the app, only while sync is on here; a click opens the pane. "Syncing" shows there only when a pass has been
busy for 2 seconds, so that the line does not flicker. The row is narrow, so it has a few words ("Synced", "Syncing…") and the tooltip the rest (time, count). With a problem it says "Not fully synced", the reason in the tooltip. Meetings that cannot be synced while the rest is
("too large"…) are counted: "Synced, except 2". Synced meetings have no mark of their own: a mark on every row would hide the few that matter.

**Stopped by itself.** A notice on Home says why and has the button to go on: the session ended, this computer was removed, everything was deleted or started over on
another computer, Pro expired (`SyncView.stopped`). Not for what the user did on this computer (turning off, deleting, signing out). Closed, it stays closed for that reason until sync
has been on, or access renewed, in between. A removed computer is signed out first, so there it says that the session has ended, and after signing in that it was removed.

**Keep only on this computer.** In the ⋯ menu of a meeting, also before and during the recording, so that a sensitive meeting never leaves. The meeting shows a mark and cannot
be shared. "Sync this meeting" in the same menu undoes it.

- Already synced: the app asks first. The server deletes the content at once, without the 30 days, and the other computers move their copy to the Trash.
- Offered on the computer that has the recording, so that the recording never goes to the Trash. If that computer is not in the list any more (removed, or sync turned off
  there), offered on any. If it comes back, it keeps its copy with the recording, marked as not synced.
- Chosen while sync is off here, for a meeting the server has: the app says that it takes effect when sync is turned on again.
- Offered as soon as the account has the feature, also before sync is turned on here: a meeting can be kept out from the start.
- Another computer with unsent edits keeps its copy, marked as not synced, and says so.
- Shared with chosen people (once sharing exists): this also stops the sharing. The question names who loses access. "Sync this meeting" later does not share it again.
- In a team workspace: not offered, because the meeting is the team's. It has to be moved back to the private workspace first.
- Offline: the app says that the server and the people it is shared with still have it, until the server has confirmed.

**Computers.** Settings → Sync lists the ones that sync, this one first, each with a dot and when it last synced. The server notes that to the hour, so
another computer says "in the last two hours" or "around 14:00"; whether it has every change is not known here. The list is asked for when the pane opens, then at
most once a minute (window focus, each pass of sync) and at once when a computer joins or leaves. Offline: the list from before stays, with the reason. "Remove" signs that computer out, and it can no longer sync. What it
already has stays on it, and the app says so. Signed in again there, it does not go on by itself: it needs the recovery code. If someone else may have
the computer, a new code is needed as well, because the old one can be read on it.

**Deleted meetings.** "Recently deleted" in Settings → Sync lists what was deleted in the last 30 days, with "Restore".

**Another account.** When a second account turns sync on here, the meetings already on the computer are left out and marked, and its folders, terms, templates and
contacts are neither sent nor mixed with the account's. Settings → Sync says so, with "Sync them too". For one meeting: "Sync this meeting" in its ⋯ menu.

**Turning it off.** Per computer, at once, also offline. Everything stays, here and on the server; the computer leaves the list and stays signed in. Its keys stay
too, so turning it on again needs no code. Meetings edited meanwhile are then merged. Meetings deleted here while sync is off are deleted only here: they come back.

**Deleting the synced data.** "Synced data" → "Delete…" in Settings → Sync deletes everything on the server and ends sync on all computers. Files on
computers stay. A computer that is signed in but does not sync has it too. It works without Pro too.

## Objects

The server stores **items** made of **parts**. A part is the unit that is sent, versioned and merged, so edits to different parts never collide.

| Item | Part | Holds |
|---|---|---|
| meeting (`uid`) | `info` | title, date, duration, folder, template, terms, context, name of the recording computer, list of versions, version shown |
| | `transcript/<version>` | segments, ASR model, layers. Never changes once written |
| | `summary/<version>` | summary with its ticks and edited lines, title, LLM model, template, speaker names |
| | `mine` | My notes. A part of its own, so it is never shared with the meeting |
| | `voice` | per version: voice vectors of the speakers, and which contact each one is. Never shared either |
| library (item `library`) | `folders`, `terms`, `fixes`, `templates` | the matching file; `fixes` is the user's own, not the ones that come with the app |
| | `keys` | API keys by service ([API keys](#api-keys)) |
| | `voices/<model>` | contacts. Vectors of different embedding models are not comparable, so one part per model |

- A meeting is addressed by `uid`. Its `id` is chosen per computer: if the folder name is taken, `-2` is added.
- A library part has every optional field filled in, so that "none" can be told from "not known to this app". An entry this app could not use makes the whole
  part unreadable to it: dropped quietly, it would look deleted.
- Contents are JSON, compressed, then encrypted. Each has a schema version. Unknown fields are kept when writing back.
- Versions without an `id` (older notes) get one from their `createdAt`, the same on every computer.

Measured on 21 real notes: 97 KB each on average after gzip, 395 KB at most. 1,000 meetings are about 100 MB.

## Keys

```
recovery code ──► account key ──► key of the private workspace ──► every part
```

Each arrow: what is on the right is stored on the server, encrypted with the key on the left.

- **Recovery code:** 128 random bits plus check digits, 28 characters in groups of 4, without look-alike characters. Typing mistakes are caught on the
  computer. It is random and long, so it cannot be guessed offline, as a password could.
- **Account key:** random. A new code re-encrypts only this key; the old code then stops working. The server replaces it only if it is still the one the app saw: two computers
  making a new code at once, or one starting over meanwhile, never leave a code that opens nothing.
- The code itself is on the server too, encrypted with the account key, so that every computer can show the code that counts. Whoever has the account key can read
  everything already, so this gives nothing away.
- **Workspace key:** random, with a version number.
- On the computer, the account key and the code are in `secrets.json`, encrypted by the system keychain (`KeyStore`, field `syncKeys`), with the
  computer's id: an app home copied to another computer cannot be decrypted there, so that computer asks for the code and gets its own id.
  Signing out keeps them, tied to the account: signing in again needs no code. When sync ends here for another reason than "turn off" (removed, deleted, started over), the
  keys go and only the id stays: meetings kept or recorded on this computer are known by it. They never go to the renderer (except
  the code, when shown), the CLI or the log.
- WebCrypto only, no new dependency: AES-256-GCM with a random 96-bit nonce per write, HKDF-SHA-256 to turn the code into a key. Checked in Electron 45.
- Each encrypted part is tied to its format version, workspace, item, part name and revision (AES-GCM additional data). The server cannot swap two parts or pass
  an old revision off as a new one.
- In a private workspace the app refuses a part that is not encrypted, so the server cannot slip one in. The server takes none either (key version 0).
- The workspace key is encrypted with the account key, not with a public key: anyone can encrypt to a public key, so the server could hand out a key it knows.

The formats are fixed by tests with known values (`test/adapters/cloud-crypto.test.ts`, `test/domain/sync.test.ts`): data on the server and codes people
wrote down must stay readable.

What the server can see: item ids, part names, sizes, times, which computer wrote, and the account. Computer names are encrypted.

## API keys

Keys saved in the app (Anthropic, OpenAI, Soniox), never one from the shell's environment, nor those of Custom services (they stay on their computer). Off by default: with it on, whoever has the recovery code and the account
can spend money, not only read. Which provider and model are used stays per computer: one may run a local model where another needs a service. A computer that had
chosen a service without a key uses it as soon as the key arrives.

- **No readable copy on disk.** On the way the keys are in memory only: decrypted by the keychain, encrypted with the workspace key. The other computer saves them in
  its own keychain. The files in `sync/` are not encrypted, so `SyncStore.saveBase` leaves this part out, both as the base for merging and as a write being sent.
- **What both sides had last** is kept as SHA-256 hashes, in `secrets.json` (field `syncedKeys`, encrypted) with the account and the `epoch`. In the same file as the keys on
  purpose: when that file is lost or the keychain reset, the hashes go too, so missing keys do not look like removed ones.
- **A lost answer:** the same write is not sent again, because it is not kept. The hashes of what was sent are, so when it turns out that the server has it, it counts as
  this computer's own.
- **Merging:** the side that changed wins; both changed: the later one. Removed on one side and replaced on the other: the new key stays. The first time, the account's key
  replaces another one for the same service here.
- **Removing** a key removes it on every computer that syncs them. Removed while it does not sync here (switch or sync off, signed out): only here, and it comes back when
  syncing goes on.
- A key that is saved but cannot be decrypted is not a removed one. Keys of services this app does not know are passed on unchanged.
- Another account turns sync on here, with keys here and the switch on: they are left out with the library, until "Sync them too".
- A computer taken off the list keeps its keys. A lost one: the keys have to be revoked at the services. The pane says so.

## Sending and receiving

**Order.** Each workspace has a counter. Every accepted write gets the next number, `seq`. Clocks of computers are never compared.

**Receiving.** "What changed after `seq` N?", in pages. The app then fetches the parts it does not have. It saves N only after the page is applied.
Small parts come several per request (40 parts or 10 MB at most): a new computer with 1,000 meetings needs about 5,000 parts. A download fails when nothing arrives for a while, not after a fixed
total time, and continues where it stopped.

**Sending.** A write names the revision it is based on. If the server has a newer one, it answers 409; the app fetches it, merges and tries again.

1. The server checks the session, the entitlement, the size and the revision.
2. It notes the new R2 object in `blobs_to_delete` (due in 24 h), then writes it, under a new random name.
3. In one D1 transaction: the part points to the new object, `seq` goes up, the new object leaves `blobs_to_delete`, the old one enters it.

A write that breaks off at any point leaves the old version in place, and the nightly job deletes the leftover. R2 objects are never overwritten, so nothing
depends on how R2 orders two writes to one name.

- D1 cannot branch inside a transaction. So the first statement of every change holds all its conditions and marks `sync_state` with a random id; the
  others act only where that mark is theirs (`src/sync/store.ts` there).
- A write names the `epoch` it knows: after starting over, an old computer cannot send content encrypted with the old key.
- Deleting names the last `seq` of the meeting the app has seen: if there is a later edit, it is refused with 409.
- A write carries a random `writeId`. If the answer was lost and the app sends again, the server recognizes it and answers success.
- A write being sent is frozen. Edits made meanwhile are a new write with a new `writeId`, based on the revision the first one gets. Otherwise, after a lost
  answer, the server would take the retry for the old write and the new edits would be lost.
- Parts of a version that was replaced ("Summarize again") stay on the server until the meeting is deleted.
- After a 409 the app waits a short random time before trying again, so that two computers do not keep refusing each other.
- A new meeting is sent with `info` last. A meeting without `info`, or a version whose parts have not all arrived, is not shown.

**The library** goes before the meetings in each pass, so that their folders and contacts are there. Its lists are independent: one that cannot be read, here or on
the server, does not hold up the others. Reading a file, merging and writing it happen without a pause, so an edit in the app is before or after it, never lost.
When folders or contacts become one while a meeting is recorded or processed, that list waits: the meeting may name the old one.

**When.** 3 s after an edit (My notes: 10 s after the last key, and when leaving the box), at launch, when the window gets focus (at most once a minute),
and every 5 minutes. After an error: waits longer each time, up to 15 minutes. The access token is reused until it expires instead of refreshing the session every time.

**Content that was deleted and sent again.** When a meeting was kept on one computer and then synced again, its revisions start from 1. A computer that was away sees a revision
that is not higher but came later. What else it knows about that meeting's parts is then worthless (a part it had sent may be gone), so it forgets it and lists everything once
more from the start; contents it has are not fetched again.

**Finding local changes.** At each sync the app compares files with what it last synced (time and size, then hash). Events in the app only make it
start sooner. Changes made by the CLI are therefore found too.

**Local state.** `sync/` in the app home, one folder per account: `state.json` (`seq`, `epoch`, meetings left out, kinds left out, sync turned off here), and per meeting the revision of each part, unsent
deletions and a copy of the last synced `info`, `mine`, `summary` and `voice` (the base for merging). `library.json` and `library.base.json`: the same for the library. If it is lost or unreadable, the next sync compares everything again. That never deletes anything.

## Two computers changed the same part

Merging runs in the app, in `domain/sync/`: pure functions, unit-tested. "Later" means later to reach the server.

| Part | Rule |
|---|---|
| `info` | field by field; the same field changed twice: the later one wins |
| `mine` | line by line against the last synced text: changes in different places are both applied. The same place changed twice: both are kept there, the second under a line with its computer's name and the time |
| `summary` | ticks and speaker names one by one; the same one changed twice: the later one wins. Lines the user edited: line by line like `mine`, without a label; the same line changed twice: both are kept. A line moved on both computers stays once |
| `transcript` | never changes |
| versions | both kept. Same model and template: the later one replaces the other, as "Summarize again" does today. One the user edited (`edited`) is never replaced, also when the other computer had already done so |
| library lists | entry by entry (folder id, term, template id, contact id), then field by field. Changed here and deleted there: kept |
| a template | the same field changed twice: both are kept, ours as a template of its own with this computer's name |
| API keys | service by service, see [API keys](#api-keys) |
| a contact's voice | changed on one side: that one. On both: the one built from more speech |

**First sync of a computer that already has data** (no base yet): everything from both sides is kept.

- The same `uid` on both sides (app home copied from another computer) is one meeting: fields from the account win, a tick on either side counts, in My notes,
  lines both sides have appear once and the others are all kept.
- Two contacts with the same name become one, and the notes here point to it. The app requires contact names to be unique.
- Two folders with the same name become one, and the meetings here move to it. Exception: two folders every computer already knows get the same name at once; both
  stay, one as "Name (2)", because meetings on other computers point to each.
- Starter terms still untouched on the new computer are not counted as the user's. Otherwise, starter terms deleted on another computer would come back.
- A library file that is missing is not a deletion of what was in it: it is written again from the account.
- A contact renamed elsewhere is renamed in the notes here too, also in meetings kept only on this computer.

## Deleting

- Delete sends the meeting to the Trash here, then on every other computer, **including the recording on the computer that has it**. The confirmation says so.
- The server keeps the content 30 days for "Restore", then deletes it. A small marker without content stays, so a computer that was off for months still learns of it.
- **Deleted here, edited there:** the edit wins, whichever arrives first. The meeting comes back without its recording, which stays in the Trash; the app says so.
- **Restore** brings back the notes. The recording comes back only by putting its folder back from the Trash. The app recognizes the folder by its `uid` and also
  restores the meeting on the server.
- **Files missing** without a Delete in the app: never a deletion. One meeting missing: downloaded again. The whole recordings or notes folder missing (moved, disk not
  connected): sync pauses and says which folder.

## When something goes wrong

| Case | What happens |
|---|---|
| Offline, server down | everything works, "not synced", tried again later |
| The app quits in the middle | continues at the next launch; every step can be repeated |
| The meeting is being recorded or processed here | that meeting waits, others sync |
| Synced content arrives while a name, title or term is being typed | the list changes around the field; what is typed stays and is not saved before the user leaves the field |
| The user is typing in My notes | the incoming text waits until they leave the box, then merges. Every save also compares the file with the text the edit started from, and keeps both if it changed |
| A file changed between reading and writing | checked just before writing: merged again, not overwritten |
| Disk full, file not writable | nothing half-written (temp file, then rename); `seq` not saved, tried again |
| Local file broken | not sent and not overwritten, as today; that meeting is marked. A library file: the status line says so |
| A part cannot be decrypted or read | skipped and reported; the local copy stays; others sync |
| Data written by a newer app | left alone and not sent back; the app asks for an update |
| The format changes so much that older apps would damage it | the workspace has a minimum app version; an older app stops syncing and asks for an update |
| The notes folder is in iCloud Drive, Dropbox, OneDrive… | a warning when turning sync on: two services syncing the same files make duplicates. A file that service has not downloaded yet is missing, not deleted |
| Wrong recovery code | refused on the computer; nothing changes |
| Two computers turn sync on for the first time at once | the first one sets the keys, the second is asked for the code |
| System keychain reset | signed out; asks for the code again; local data stays |
| Signed in with another account | nothing is sent before asking; the default is not to add this computer's meetings |
| Computer removed from the list | signed out, sync stops, data stays; after signing in it asks for the code |
| Session ended | sync stops, data stays; goes on after signing in |
| Turned off without a connection | off at once; the server is told later |
| Synced data deleted from another computer | sync ends here, the app says why; turning it on makes a new code |
| The code was changed on another computer | noticed at the next check; the dialog with the code asks the server each time it opens |
| The server was restored from a backup | the workspace gets a new `epoch`; every computer compares everything again and sends what is missing. One set up after the backup is not in the list: it asks for the code |
| Two folders with one `uid` | the one with the recording stays, the other goes to the Trash once merged |
| Pro expired (403) | sync stops, unsent edits stay marked, data stays |
| Out of space (429) | says so; receiving goes on |

After Pro expires, the server keeps the content for 90 days. During that time the user can still download and delete, but not send. Renewing later than that: the
computers send everything again.

## Server

Two modules in `gomnote-cloud`: `entitlements` (granted by hand until billing exists) and `sync`. One R2 bucket, in Asia-Pacific. Sending, restoring and
setting the keys need Pro; reading, deleting, a new code and removing a computer need only the account. Content is given only to computers in the list (409
`device_required`): one that was removed gets none, even signed in again.

| Endpoint | |
|---|---|
| `GET /v1/sync` | keys, `epoch`, space used, computers |
| `POST /v1/sync/keys` | sets the keys, only if there are none (409 `already_set_up`) |
| `PUT /v1/sync/code` | a new recovery code, if the one it replaces is still there (409 `conflict`) |
| `DELETE /v1/sync?epoch=` | deletes everything, the keys and the list of computers too |
| `PUT`, `DELETE /v1/sync/device` | registers or renames this computer; removes one and ends its session (not one's own) |
| `GET /v1/sync/changes?after=` | items and parts changed since |
| `POST /v1/sync/fetch` | contents of several parts |
| `PUT /v1/sync/part` | sends one part |
| `POST /v1/sync/item` | delete, restore, keep on one computer, release |

| Table | Holds |
|---|---|
| `entitlements` | workspace, feature, until when |
| `account_keys` | user, account key encrypted with the code, the code encrypted with the account key |
| `workspace_keys` | workspace, key version, encrypted workspace key |
| `devices` | user, id chosen by the app, session, encrypted name, last seen |
| `sync_state` | workspace, `seq`, `epoch`, minimum app version, bytes used |
| `items` | workspace, item, deleted when, content purged, the computer it is kept on |
| `parts` | workspace, item, part, revision, `seq`, key version (0 = not encrypted), R2 object, size, `writeId`, device |
| `blobs_to_delete` | R2 object, the item it belonged to, due when |

- `parts` and `items` have an index on `(workspace_id, seq)`; primary keys start with `workspace_id`.
- Content goes through the Worker in both directions, so every read and write is checked. No public or presigned R2 link.
- Limits: 10 MB per part, 5 GB per workspace. Not measured: whether they fit heavy use.
- "Delete at once" (kept on one computer, starting over) also deletes older revisions still waiting for their 24 h.
- Nightly job: due objects, content of meetings deleted over 30 days ago, content 90 days after Pro expired.

- Every query of a request uses an index; a server test runs each endpoint and fails on one that reads a whole table.
- "What changed" with no news is by far the most frequent request: 3 trips to the database, 8 rows read. Sending a part: 6 trips, 14 rows read.
- Measured on a development machine (local D1, not Cloudflare), 1,000 accounts: 200 requests/s with a median of 5 ms, queueing from 400/s. 100 requests/s are about 27,000
  computers with the app open, each asking every 5 minutes.

Measured on Cloudflare (`npm run load` in `gomnote-cloud`, with a Worker, database and bucket of its own; 2,000 accounts, Worker in Singapore):
- 130 requests/s for 30 s without an error, about 35,000 computers with the app open. The middle request waits 30 ms for D1 and takes 0.1 s from Vietnam; sending a part takes under 1 s.
- From 160 requests/s, D1 refuses some: "overloaded, too many resources consumed within a 10 second window". Requests do not get slower before that, so waiting times give no warning.
- The app gets a 500 then, changes nothing and tries again after 30 s, then less and less often. Sign-in and Gomnote AI use the same database and would fail too.

**In the app**, 500 meetings with a 225 KB `note.json` each, against a server on the same machine (so without the network's delay): the first computer sends all in 19 s, a new
one receives all in 2.5 s, a pass with nothing new takes 0.03 s. The main process, which also writes the recording, was never held longer than 144 ms.

## App modules

| Layer | File | Role |
|---|---|---|
| core | `core/cloud.ts`, `core/schema/sync.ts`, `sync-library.ts` | API calls; schemas of the parts and the local state |
| domain | `domain/sync/recovery-code.ts`, `cloud-folder.ts`, `parts.ts`, `merge.ts`, `library.ts`, `api-keys.ts` | the code; is a folder synced by another service; session.json + note.json + notes.md ↔ parts; merging a meeting; merging the library; merging the API keys |
| adapters | `adapters/cloud/crypto.ts`, `adapters/cloud/parts.ts`, `adapters/storage/sync-state.ts` | encryption; a part ↔ what is sent (JSON, gzip, encrypted); `sync/` |
| app | `app/sync.ts` | `SyncService`: the keys, the code, the list of computers, turning off, deleting |
| | `app/sync-engine.ts` | `SyncEngine`: when, what, order, retries, deletions, keeping a meeting here |
| | `app/sync-files.ts` | the files of a meeting: find, has it changed, read, write |
| | `app/sync-library.ts` | the library's files ↔ parts; meetings and notes follow folders and contacts that became one |
| | `app/sync-keys.ts` | the API keys: what both sides had last, what is to be sent |
| electron | IPC, `renderer/app/sync.ts` | the pane Settings → Sync: computers and their status, code, recently deleted, turning on and off. The line in the sidebar and the notice on Home: `renderSideSync`, `syncStoppedBar`. Marks and menu of a meeting: `ui.ts` `syncText`, `meeting.ts` `keepItem` |

A request goes through `AccountService.call`: it keeps the access token until the server refuses it, then refreshes the session once. Every 10 minutes at
most, a computer that is set up checks that its keys still hold: a new `epoch` with the same keys is taken over, other keys mean the new code is needed, no
keys mean sync is off, and a computer that is not in the list was removed. Without a clear answer nothing changes. A computer that does not sync asks once after
the start or signing in, only to know whether there is something to delete; never when the account never had the feature.

Files are read and written through the existing repos. Recorder, pipeline and CLI do not know about sync.

## Prepared for sharing

Not in the first version. Everyone has one private workspace, and can create team workspaces and invite people. A meeting is in exactly one workspace. New
meetings always start in the private one.

| Who can see it | How | Where the meeting is | Can the server read it |
|---|---|---|---|
| only me | default | private workspace | no |
| chosen people, read-only | "Share with…" | private workspace, plus a readable copy on the server; listed under "Shared with me" for them | the copy, yes |
| the whole team | "Move to team" | team workspace; one copy, not two | yes |

- Shared content is encrypted on the way and on Cloudflare's disks, but we could read it. The app says so before the first share, and "Privacy" in the READMEs too.
- Nothing becomes readable by the server without the user sharing it. New meetings never start in a team.
- My notes and voice data are never shared: they stay encrypted in the owner's private workspace. Each member has their own My notes. The recording stays where it is.
- The summary may contain points from My notes, so the app asks the user to check it before sharing.
- Contacts are not shared: others see speaker names only.
- The readable copy of a meeting shared with chosen people follows the owner's edits. "Stop sharing" deletes it from the server.
- Moving to a team: the team's copy is complete before the private one is removed, so breaking off in between loses nothing.
- Someone invited only signs in: no recovery code and no waiting for another computer. Stopping or removing them takes effect at once on the server. What they
  already downloaded cannot be taken back.
- Only the person who shares needs Pro. Someone who only reads does not.
- One address, `notes.<APP.domain>`, for the server and for pages people open in a browser: the app calls `/v1/…`, a shared meeting is `https://notes.<APP.domain>/<id>`.
  Not on the main domain: these pages show what users wrote, so they stay apart from the website.
- Links on the web, live editing by several people, and search or questions across a team's meetings on the server are possible for shared content. Each is decided on its own.

What the first version does for this: every row has a workspace; a part records whether it is encrypted, so team workspaces use the same tables and the same sending and
receiving; My notes and voice data are parts of their own; the feature is granted to a workspace, not a user.

To decide with sharing: roles, links on the web, whether the transcript is shared or only the summary, how long the server keeps what a team deletes, what happens to a team's
meetings when its owner leaves.

## Trying it

In `gomnote-cloud`: `npm run dev:fake -- --port 8790 --persist-to <dir>`, then here `GOMNOTE_CLOUD_URL=http://localhost:8790` with a `GOMNOTE_HOME_DIR` of its own.
Not the port your own app uses: a server with another database ends its session. Sign in, then `npm run grant` there.

## Building it

1. Done: entitlements on the server, and the lock in the app.
2. Done: server: sync. Recovery code and keys: turning on, second computer, starting over.
3. Done: meetings: send, receive, merge, delete, restore, keep on one computer.
4. Done: library: folders, terms, fixes, templates, contacts.
5. Done: list of computers, turning off, deleting synced data, a new recovery code.
6. Done: two real computers, against the deployed server. The README of `gomnote-cloud` has a checklist for trying a new version the same way.
7. Done: load test, on a development machine and on Cloudflare.

Tests: merging as pure functions, every pair of edits; computers in temp folders against a fake server that drops answers (also with new edits before the retry), breaks off and reorders
(`test/app/sync-engine.test.ts`), also with random histories on three computers that turn sync, and what syncs, off and on: `SYNC_RUNS=300 SYNC_FROM=1000` runs more and other ones than the 40 of `npm test`. Run some after every change of
the engine or of merging. Speaker
names and ticks unchanged after a round trip; a meeting kept on one computer never reaches the server; server tests that one workspace cannot reach another; the cases in [pro.md](pro.md#adding-a-pro-feature).
