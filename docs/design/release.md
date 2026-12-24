# Release build

The `.dmg` people install: packaging, signature, notarization, and what keeps the macOS permissions across updates.

Design notes: how this part works, why, and the measurements so far.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Commands

```bash
npm run release                 # release/<Name>-<version>-arm64.dmg, signed + notarized
npm run release -- --adhoc      # …-adhoc.dmg: no Apple account, to try the packaging. Not to hand out
```
`scripts/release.sh`. The version is the one in `package.json`. Without a certificate it stops; it never falls back to ad-hoc on its own.

## One-time setup (Apple Developer Program)

1. Join the program, then create a **Developer ID Application** certificate (Xcode → Settings → Accounts → Manage Certificates, or
   developer.apple.com → Certificates) and have it, with its private key, in the login keychain. Check: `security find-identity -v -p codesigning`.
   Back up the private key (.p12) somewhere safe, outside the repo.
2. Create an app-specific password at account.apple.com, then save the notarization sign-in in the keychain (it asks for the password):
   `xcrun notarytool store-credentials gomnote-notary --apple-id <apple id> --team-id <team id>`

Several certificates: `<PREFIX>_SIGN_IDENTITY=<SHA-1 or name>`. Another profile name: `<PREFIX>_NOTARY_PROFILE`. No secret is in the repo or the script.

## Permissions across updates

macOS ties Microphone / System audio recording / Automation to the app's *designated requirement*:
- Developer ID: bundle id + Team ID. Same after any rebuild, code change or Electron upgrade → permissions stay. The script checks this.
- Ad-hoc: a hash of the executable. Changes with the build → macOS may ask again.

So **never change after the first release**: the bundle id (`app.gomnote`, `APP.domain` reversed) and the Apple team. The dev app keeps `local.gomnote`
(`make-bundle.sh`): another app for macOS, with its own permissions, but the same data in `~/Library/Application Support/gomnote`.

## What is in the bundle

- `vendor/<Name>.app` from `make-bundle.sh` (name, icon, permission texts), copied, with the release bundle id and version.
- `Contents/Resources/app/`: compiled code, production packages (`npm ci --omit=dev`; ONNX Runtime for macOS only), `whisper-server`, `llama-server`,
  `mic-watch`, `data/lexicon/`, the starter glossary. Same relative paths as the repo, so `core/config.ts` has one way to find them. Plain folder, no asar:
  the native binaries and the CLI children need real files. Never `data/private`, never models (the app downloads them).
- `Contents/Resources/licenses/`: everything THIRD_PARTY_NOTICES.md says must ship.
- The code is compiled into a staging folder: a release never changes `dist/` or the dev bundle under a running app.

**User data is never inside the `.app`**: an update replaces it whole, and writing into it breaks the signature. Models and notes default to
`~/Library/Application Support/gomnote/{models,notes}` (`defaultConfig`, `core/config.ts`), installed or run from source, so both share all data.

## Native binaries

Built on one Mac, run on others: macOS **14.0** or later (`CMAKE_OSX_DEPLOYMENT_TARGET`, `-target` for mic-watch; ONNX Runtime and the CoreAudio process
list need 14 too), and only system libraries. `release.sh` checks both for every binary. Without these flags the builds needed the macOS of the build machine,
and `llama-server` was linked to Homebrew's OpenSSL.

`release.sh` also refuses a binary not built from the version pinned in its script: `scripts/setup-native.mjs` (whisper, llama) writes the tag
they built next to the binary (`bin/*.tag`), mic-watch's `build.sh` writes the hash of its sources (`vendor/mic-watch.src`), and
`--check` compares them (exit code only). It never builds on its own (checks first, nothing slow before they pass): it names the
command to run. `npm run app` uses the same scripts with `--if-needed`, which rebuilds instead.

## Signature

Inside out, hardened runtime everywhere. Entitlements: `assets/entitlements/app.plist` (main app + plain helper: JIT, microphone, Apple Events) and
`helper.plist` (renderer/GPU/plugin: JIT). The native servers get none. Ad-hoc builds add `disable-library-validation` (no Team ID = every library is foreign).
The app is notarized and stapled first, then the dmg: the app opens offline after being copied.

## Tried / not tried yet

- Tried, ad-hoc build copied out of the dmg into a folder with spaces, M1 with macOS 26: onboarding, audio-mock recording, pipeline with large-v3-turbo,
  speakers and the local LLM; the signature stays valid after use. dmg 154 MB, app 424 MB.
- **Not tried yet**: Developer ID signature and notarization (no account), real mic + system audio from the release bundle, permissions kept after a real
  update, a Mac without dev tools, macOS 14/15.

## Publishing a version

1. Bump `version` in `package.json`, move "Unreleased" in CHANGELOG.md.
2. `npm run release`.
3. Install it on a second Mac and record a short call.
4. Upload the dmg.
5. Only then change `src/release.ts` in `gomnote-cloud` and deploy it (format: "Update notice" in [app.md](app.md)): it is what tells users.
