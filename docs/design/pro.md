# Pro features: the framework

Account, entitlements, the lock in the UI, and where a Pro feature plugs in. Decision: [ADR 0014](../decisions/0014-pro-server-side.md).

**Not built yet.** This file covers only what every Pro feature shares. The features themselves, prices and plans are not decided here.

## Two repos

| | `gomnote` (public, MIT) | `gomnote-cloud` (private) |
|---|---|---|
| Account | sign-in button, keeps the token | users, sign-in pages, tokens |
| Payment | "Upgrade" opens the website | checkout, payment webhooks, plans |
| Entitlements | caches the answer, shows locks | source of truth, checks every request |
| A Pro feature | UI + client | API, storage, web pages |

The API contract (zod schemas) lives in the public repo, `core/schema/cloud.ts`; the server follows it. Paths are versioned (`/v1/…`): installed
apps do not update themselves, so a version stays up as long as apps in use call it, and changes within a version only add fields.

## Client modules

| Layer | File | Role |
|---|---|---|
| core | `core/cloud.ts` | `CloudClient` interface, `FeatureId`, `Entitlements` |
| core | `core/schema/cloud.ts` | schemas of the server's answers |
| domain | `domain/account/features.ts` | `featureState()`: pure, unit-tested |
| adapters | `adapters/cloud/` | HTTP client, and a fake one for tests |
| app | `app/account.ts` | `AccountService`: sign in/out, refresh, cache |
| electron | IPC + renderer | account section in Settings, lock, upgrade dialog |

The base URL comes from `APP.domain`; `GOMNOTE_CLOUD_URL` overrides it for development. The usual layer rules apply
([architecture.md](../architecture.md#directory-layout)). Recorder, pipeline and CLI do not know about accounts.

## Entitlements

```ts
interface Entitlements {
  features: string[];        // ids the account may use now; ids this build does not know are ignored
  expiresAt: string | null;  // null = no end date
}

type FeatureState = "locked" | "expired" | "available";
featureState(id, signedIn, entitlements, now): FeatureState
```

- The server sends **features, not a plan name**. Plans, trials and promotions then change on the server, without an app release.
- `featureState()` is the only place that decides. No `isPro` checks elsewhere; the renderer receives the states in `AppState`.
- `FeatureId` lists only features that this build can run. An unfinished feature is not listed, so it shows no lock.
- Refreshed at app start, once a day, after sign-in, and when the window gets focus after "Upgrade" was clicked.
- The last answer is cached, so a paying user who is offline sees no lock. Past `expiresAt`, the cache counts as expired.
- Editing the cache only hides the lock: the server still refuses.

## Sign-in

1. The app opens the system browser: OAuth authorization code + PKCE, redirect to `http://127.0.0.1:<random port>`. No password is typed in the
   app, and no URL scheme has to be registered.
2. The refresh token is stored encrypted in `secrets.json` (`KeyStore`, Electron `safeStorage`), the access token in memory only.
3. Tokens stay in the main process: never sent to the renderer, the CLI child process or the log.
4. Sign out: revoke the token, delete it and the cached entitlements. Meetings on the device are untouched.

Isolated runs (self-test, screenshots) use the fake client, never the real account.

## The lock

| State | Control | Click |
|---|---|---|
| `available` | normal | runs the feature |
| `locked` | with a lock | dialog: what it does, "Upgrade", and "I have an account" when signed out |
| `expired` | with a lock | dialog: "Renew", and that data on the device is still there |

- "Upgrade" opens the website in the browser. The app handles no payment data.
- The dialog opens only on a click, never on its own, and never plays a sound.
- One shared lock component and one dialog, given a `FeatureId`; features do not draw their own.

## Server

Four parts, kept apart:

- **identity**: users, sessions, tokens.
- **billing**: payment providers and their webhooks. Writes entitlements; nothing else reads billing.
- **entitlements**: which workspace may use which feature, until when. Can also be granted by hand, so Pro can be tried before billing exists.
- **features**: one module each. Asks entitlements before every request; never asks billing.

Everything stored belongs to a `workspaceId`, not a user. A personal account is a workspace of one, so teams can come later without moving data.

Errors the client treats specially:

| Answer | Client |
|---|---|
| 401 | refresh the token once, then show as signed out |
| 403 `feature_required` | refresh entitlements, show the upgrade dialog |
| 429 `quota_exceeded` | say which limit and when it resets |
| network error, 5xx | "try again later"; nothing local changes |

## Adding a Pro feature

1. Write its own design file: what leaves the device, how long it is kept, how it is deleted.
2. Server: a module, behind its entitlement check.
3. Client: an id in `FeatureId`, its calls in `CloudClient`, a use case in `app/`, a control that uses the shared lock.
4. Refer to a meeting by `uid`, never `id` ([data-files.md](data-files.md#meeting-identity-id-and-uid)).
5. Tests: `locked`, `expired`, offline, and a 403 while the app believes the feature is available.
6. Update "Privacy" in both READMEs before release.

## Decided later

- Which features are Pro, prices, plans, trials.
- Whether the server can read content or it is end-to-end encrypted. Decide **before the first feature that stores meeting content**: hard to change after.
- Server stack, hosting region, sign-in methods, payment providers.
