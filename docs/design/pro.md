# Pro features: the framework

Account, entitlements, the lock in the UI, and where a Pro feature plugs in. Decision: [ADR 0014](../decisions/0014-pro-server-side.md).

**Built:** the account (sign in with Google, stay signed in, sign out), its profile, entitlements (granted by hand) and the lock, on both sides; two Pro
features, [sync](sync.md#building-it) and [Gomnote AI](cloud-llm.md). The server is live at `https://notes.<APP.domain>`, with Google sign-in, and in use on two computers.
**Not built yet:** billing. Until then, Pro comes from [a free place](#free-places) or by hand, on the admin pages.

`CLOUD_URL` (`core/app.ts`) points every build at the server, so the lock offers what is in `FEATURES` to everyone: a feature goes in there only once it is ready
for release, with "Privacy" in both READMEs and `gomnote.app/privacy` updated in the same go. `GOMNOTE_CLOUD_URL=` (empty) runs the app without a server: no account, plan or lock.

This file covers only what every Pro feature shares. The features themselves, prices and plans are not decided here.

## Two repos

| | `gomnote` (public, MIT) | `gomnote-cloud` (private) |
|---|---|---|
| Account | sign-in button, keeps the token, a copy of the profile | users and their profile, sign-in pages, tokens |
| Payment | "Upgrade" opens the website | checkout, payment webhooks, plans |
| Entitlements | caches the answer, shows locks | source of truth, checks every request |
| A Pro feature | UI + client | API, storage, web pages |

The API contract (zod schemas) lives in the public repo, `core/schema/cloud.ts`; the server follows it. Paths are versioned (`/v1/…`): installed
apps do not update themselves, so a version stays up as long as apps in use call it, and changes within a version only add fields.

## Client modules

| Layer | File | Role |
|---|---|---|
| core | `core/cloud.ts` | `CloudClient` interface, `FEATURES`, `Entitlements` |
| core | `core/schema/cloud.ts` | schemas of the server's answers |
| domain | `domain/account/features.ts` | `featureState()`: pure, unit-tested |
| adapters | `adapters/cloud/client.ts`, `loopback.ts`, `crypto.ts` | HTTP client; the listener that ends a browser sign-in; encryption |
| app | `app/account.ts`, `app/profile.ts`, `app/sync.ts` ([sync.md](sync.md)) | `AccountService`: sign in/out, saved session, profile sync, entitlements cache. `ProfileService`: the profile in `config.json` |
| electron | IPC, `renderer/app/account.ts`, `renderer/app/lock.ts`, `renderer/app/profile-menu.ts` | the account card in Settings → Profile, with the plan; the lock and its dialog (shown in the feature's own pane); email and plan in the sidebar's [profile card](app.md#profile-button) |

`GOMNOTE_CLOUD_URL` overrides `CLOUD_URL` for development (https, or http on this computer only). The usual layer rules apply
([architecture.md](../architecture.md#directory-layout)). Recorder, pipeline and CLI do not know about accounts; the CLI reaches
Gomnote AI through a [relay](cloud-llm.md#client) in the app.

## Entitlements

```ts
interface Entitlements {
  features: { id: string; until: string | null }[];  // until: ISO time, null = no end; ids this build does not know are ignored
}

type FeatureState = "locked" | "expired" | "available";
featureState(id, entitlements | null, now): FeatureState  // null = signed out
```

- Each feature has its own end date. One that has passed stays in the list: that is how the app tells `expired` from `locked`.
- `/v1/auth/token` and `/v1/auth/refresh` answer them next to the user; there is no separate request.
- The server sends **features, not a plan name**. Plans, trials and promotions then change on the server, without an app release.
- The account card in Settings → Profile names a plan from the features (`plan()` in `renderer/app/lock.ts`), as text only: "Pro plan" when one is available, else "Pro plan has ended" when one is expired, else
  "Free plan", with no description. Its "Upgrade" / "Renew" opens the dialog about the plan. The profile card in the sidebar has only a small tag beside the user's name (`planTag()`: "Pro", "Expired",
  "Free") and "Upgrade to Pro" / "Renew Pro" as an entry of the menu; with Pro there is no such entry. With several plans the server has to send a name to show.
- `featureState()` is the only place that decides. No `isPro` checks elsewhere; the renderer receives the states in `AppState.features` (null = this build has no server).
- `FEATURES` lists what a build with a server offers. A feature is not released with `CLOUD_URL` set before it works.
- Refreshed with the profile (at app start, every hour), after sign-in, and when the window gets focus within an hour after "Upgrade" was clicked.
- The last answer is cached, so a paying user who is offline sees no lock. Past `until`, the cache counts as expired.
- Editing the cache only hides the lock: the server still refuses.

### Free places

Gomnote Early Access, `<server>/early-access` (server module `trial`), gives Pro for free to the first people who sign in there with Google: 100 places, 30 days, both changed on the admin pages. `gomnote.app/early-access` leads there. `gomnote.app/pro` is about the plan itself and stays when the program ends.

- Signing in there makes the same account as signing in in the app, so the app needs nothing: it gets the entitlements at its next sign-in or refresh.
  With Google instead of an email form, the address is checked and is the one the account has.
- A place is taken by a sign-in, once per account. The check and the row are one SQL statement, so there are never more than there are places.
- It never shortens Pro the account already has, and somebody who has Pro takes no place.

## Sign-in

Google only. The first sign-in creates the user and their personal workspace; there is no separate registration.

1. The app listens on `http://127.0.0.1:<random port>/callback` and opens `/v1/auth/google/start` in the system browser, with a PKCE challenge and
   a random `state`. No password is typed in the app, and no URL scheme has to be registered.
2. The server sends the browser to Google (its own PKCE, `state` and `nonce`; a cookie ties the answer to that browser), then back to the app's
   listener with a one-time code (60 s). It redirects to `127.0.0.1` only.
3. The app exchanges the code and its PKCE verifier at `POST /v1/auth/token`. Tokens never pass through the browser.

- The refresh token and the user (email, profile) are saved encrypted in `secrets.json` (`KeyStore`, field `cloudSession`), with the server they belong
  to: a session is never sent to another server. The token is never sent to the renderer (which gets the email), the CLI child process or the log.
- At launch the app shows the saved user at once, then calls `/v1/auth/refresh`. Offline or 5xx: still signed in. 401: signed out, with a message.
- Every refresh replaces the refresh token. The one before still works for 60 s (the answer may have been lost); reused later, the session ends.
  A session unused for 90 days ends.
- The server also answers an access token (1 h). The app keeps it in memory only and uses it until the server refuses it (`AccountService.call`).
  A session has one access token: each refresh ends the one before. So requests at the same time (at launch: models, sync) share one refresh, and one
  refused because its token was replaced under way goes again with the new one.
- Sign out: the session is deleted here first, then on the server if it can be reached. Meetings on the device are untouched.
- Signed out, the app only asks the server for the newest version (["Update notice"](app.md#update-notice)) and sends [feedback](app.md#feedback) when the user writes some. Neither request ever carries the account.
- Dev runs (self-test, screenshots) keep their session in memory, never the user's, unless `GOMNOTE_HOME_DIR` is set.

Try it without a Google client: `npm run dev:fake` in `gomnote-cloud` (a fake Google that approves at once), then
`GOMNOTE_CLOUD_URL=http://localhost:8787 npm run app`. Screenshot: `GOMNOTE_SCREENSHOT_VIEW=settings:profile`.

Not built yet: deleting an account from the app. Not tried yet: Windows.

## Profile

Settings → Profile is one page: the account card (only in builds with a server), then the name and "About you and your work". Signed in, these
two belong to the account (`users.name`, `users.about`); `config.json` keeps the copy the app and the CLI read.

- The account's name is Google's at the first sign-in. After that it is the user's: editing it in the app changes the account, and later
  sign-ins do not bring Google's back.
- At sign-in the account's values replace this computer's. A field that is empty in the account takes this computer's value instead. The page
  says so before signing in.
- An edit is saved here first, then sent. Not sent (offline, server down): kept in `cloudSession.pending`, shown as not synced, and sent at the
  next sync. Per field, the last edit to reach the server wins.
- Sync = refresh the session, send unsent edits, take the account's profile: at launch, after an edit, and every hour while the app runs.
- Sign out: the profile stays on this computer. Edits not sent by then stay here only.
- The profile is about a person, so it belongs to the user, not to a workspace.

## The lock

| State | Control | Click |
|---|---|---|
| `available` | normal | runs the feature |
| `locked` | with a lock | dialog: the Pro plan, "Upgrade", and "I have an account" when signed out |
| `expired` | with a lock | dialog: "Renew", and that data on the device is still there |

- The dialog is about the Pro plan as a whole, never one feature alone: it lists every id in `FEATURES`, the clicked one first, and says that more will come and that what runs
  on the device stays free. Opened from the plan ("Upgrade" in the profile), it starts from no feature.
- "Upgrade" and "Renew" open `UPGRADE_URL` (`https://<APP.domain>/pro?feature=<id>`, without `feature` when opened from the plan) in the browser. The app handles no payment data.
- The dialog opens only on a click, never on its own, and never plays a sound.
- A page of Settings that is a Pro feature as a whole (Sync) also has a lock at the right end of its menu entry, in both states (`lockMark`). A click opens the page as usual.
  AI models has none: it works without Pro, and the lock is on the service inside it.
- One shared lock component and one dialog, given a `FeatureId` or "pro"; features do not draw their own (`lockButton`, `openLockDialog` in
  `renderer/app/lock.ts`; a new feature adds its name and what it does to `TEXT` there).

## Server

Cloudflare Workers + D1, where the domain and the website already are. Five parts, kept apart (billing is not built yet):

- **identity**: users, sessions, tokens.
- **billing**: payment providers and their webhooks. Writes entitlements; nothing else reads billing.
- **entitlements**: which workspace may use which feature, until when. Granted by a [free place](#free-places) or by hand (admin pages, or `npm run grant`) until billing exists. `requireFeature` answers
  the workspace the request may touch, or 403 `feature_required`.
- **features**: one module each. Asks entitlements before every request that uses the feature; never asks billing. Reading and deleting what is
  already stored needs only the account.

- **feedback**: what users write to us from the app, with or without an account ([app.md](app.md#feedback)). Belongs to no workspace.
- **admin** (`/admin`): feedback, accounts, Pro by hand, sign-ups and active accounts per day, the keys, usage and cost of [Gomnote AI](cloud-llm.md#server). For the Google addresses in the `ADMIN_EMAILS` secret only.
  An account is active on a day it signed in or refreshed its session. The server keeps the number per day and each account's last day, never who
  was active on which day.

Everything stored belongs to a `workspaceId`, not a user (except the profile and feedback). A personal account is a workspace of one, so teams can come later without moving data.

### Storage

One D1 database for all workspaces, in Asia-Pacific (`--location apac`, given at creation), plus one R2 bucket for content,
there too.

- **R2**: content (transcripts, notes…), encrypted by the app unless shared, under `<workspaceId>/…`. **D1**: accounts, entitlements, and the index of what is in R2
  (which meeting, version, changed when).
- Not one database per workspace: sign-in and entitlements need a shared one anyway, every migration would run on each database, and a Worker
  has to declare its D1 databases in its config.
- Every store function for feature data takes a `workspaceId`; SQL lives only in store files; indexes on feature tables start with `workspace_id`.
  Each feature tests that one workspace cannot read or change another's data.

D1 runs one query at a time per database. Cloudflare's figures: an indexed read takes under 1 ms, a write can take several; at 1 ms on average
the ceiling is 1,000 queries/s, at 100 ms it is 10. Past that, queries wait, then fail as "overloaded". So:

- Every query on a request path uses an index. Measured with SQLite on an M1 Pro (not D1), 200,000 users: 0.007 ms with an index, 7.4 ms without.
- Sync asks "what changed since version X", writes only real changes, and groups its queries with `batch()`.
- The client saves locally first and retries later, as the profile does.
- Before a sync feature ships: load-test a separate D1 database, measuring the wait seen by the Worker (`meta.duration` leaves out queueing).

Look at this again when a feature needs:

- several people editing the same thing live: Durable Objects, one per team workspace; accounts
  stay in D1.
- more load than one D1 database takes: Postgres (reachable from Workers through Hyperdrive).

### End-to-end encryption

Built for meetings ([sync.md](sync.md)). [Gomnote AI](cloud-llm.md#what-leaves-the-device) is outside it: the server passes the text on, so it can read it, and keeps none. Content in a private workspace is encrypted on the device before upload and decrypted only on the user's own devices. The server
never gets a key, so neither we nor anyone who gets into the server can read it.

**Shared content is the exception:** what a user shares with people or moves to a team is readable by the server
([sync.md](sync.md#prepared-for-sharing)). The app says so before the first share. The rest of this section is about private content.

| Encrypted | The server can read |
|---|---|
| audio, transcripts, summaries, notes, action items | account: email, name, "About you and your work" |
| meeting titles, people's names, voices, tags, terms, folder names | workspaces, members, entitlements |
| | meeting `uid`, version, times of change, file sizes |

What follows from it:

- Anything that reads content runs in the app: search, summaries, questions across meetings, merging two edits of the same note. The server only
  stores and passes on.
- File names, R2 paths, logs and error messages never carry content.
- Google sign-in proves who the user is but gives no key: signing in on a new computer is not enough to read the content. The key has to come from
  another device or from a recovery method.
- Someone who loses every device and the recovery method loses what is on the server. We cannot restore it, and the app must say so before the
  first upload. Files on a device stay readable without the key.
- Standard algorithms from a maintained library or WebCrypto, never our own. The format carries a version, so it can change later.
- The encryption code is in this repo, so anyone can check the claim. "Privacy" in the READMEs promises it only once it is built.

The recovery method, how a new device gets the key, the keys, algorithms and format: [sync.md](sync.md#keys), the first feature that stores content.

### Errors

Errors the client treats specially:

| Answer | Client |
|---|---|
| 401 | go again with a new token, at most twice; signed out only when the refresh itself answers 401 |
| 403 `feature_required` | refresh entitlements, show the upgrade dialog |
| 429 `quota_exceeded`, `daily_quota_exceeded` | say which limit and when it resets |
| network error, 5xx | "try again later"; nothing local changes |

## Adding a Pro feature

1. Write its own design file: what leaves the device, what of it the server can read, how long it is kept, how it is deleted.
2. Server: a module, behind its entitlement check.
3. Client: an id in `FEATURES`, its calls in `CloudClient`, a use case in `app/`, a control that uses the shared lock.
4. Refer to a meeting by `uid`, never `id` ([data-files.md](data-files.md#meeting-identity-id-and-uid)).
5. Tests: `locked`, `expired`, offline, and a 403 while the app believes the feature is available.
6. Update "Privacy" in both READMEs before release.

## Decided later

- Which features besides [sync](sync.md) and [Gomnote AI](cloud-llm.md) are Pro, prices, plans.
- Features where the server reads shared content (a public link to a meeting, processing in our cloud): which ones, and how the user agrees to each.
- Other sign-in methods, payment providers.
