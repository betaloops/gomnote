# Release build

What people install: the `.dmg` (packaging, signature, notarization, and what keeps the macOS permissions across updates) and the
[Windows installer](#windows-installer).

Design notes: how this part works and why.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Commands

```bash
npm run release                 # release/<Name>-<version>-arm64.dmg, signed + notarized, and the .zip for the self-update
npm run release -- --adhoc      # …-adhoc.dmg: no Apple account, to try the packaging. Not to hand out
```
On macOS: `scripts/release.sh` (on Windows the same command makes the [Windows installer](#windows-installer)). The version is the one in `package.json`. Without a certificate it stops; it never falls back to ad-hoc on its own.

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

Everything below `Contents/Resources` is made by `scripts/stage-app.mjs`, the same for the Windows installer: a file that must ship is added there once.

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

## Fuses

`scripts/fuses.mjs` switches off, inside the binary and before signing (macOS and Windows), the ways Electron offers to start an app with other code: `ELECTRON_RUN_AS_NODE`,
`NODE_OPTIONS` and `--inspect`. Otherwise a program already on the computer could run its own code as Gomnote, with the microphone and system audio permissions the user gave to
Gomnote. The script reads the fuses back, and stops when a new Electron has one it does not list. Check a build: `npx electron-fuses read --app <Name>.app`.
- Only installed builds. The dev bundle keeps Electron's defaults: changing it would change the signature its permissions are tied to.
- `NODE_EXTRA_CA_CERTS` is ignored too (same fuse as `NODE_OPTIONS`).
- Chromium's own switches have no fuse: with `--remote-debugging-port` another program could drive the app's windows. On macOS the installed app exits when started with any
  switch (`electron/main/launch-switches.ts`), also harmless ones like `--disable-gpu`. Not on Windows: its microphone permission is one for all desktop programs, so there is
  nothing to borrow, and Windows itself may add arguments.
- **Development variables and program paths.** Whoever starts the app also sets its environment: `<PREFIX>_SELFTEST` would make it record by itself, `<PREFIX>_MIC_WATCH` or `paths.micWatch` in
  `config.json` would run another program with its permissions. An installed app ignores them, on macOS and Windows: `env()` (`core/app.ts`) lets only the folders, `UPDATE_URL` and `UI_LANG` through,
  `loadConfig` puts the paths of whisper-server, llama-server and mic-watch back to the ones it came with. System tools are called by full path on macOS, not through `PATH`. So the self-test, screenshots and
  audio-mock work only from source; an update can still be tried on an installed app (`UPDATE_URL`).
- Not covered: a program that may change the files inside the app, and Claude Code, which is the user's own program: the app starts the one `llm.claudeCode.command` names, or the newest it finds.
- Tried on an ad-hoc build: the first and the last are blocked; near-live, notes with the local models, quitting and a crash halfway work. A Developer ID build starts, updates itself and keeps its permissions. **Not tried yet**: Windows.

## Signature

Inside out, hardened runtime everywhere. Entitlements: `assets/entitlements/app.plist` (main app + plain helper: JIT, microphone, Apple Events) and
`helper.plist` (renderer/GPU/plugin: JIT). The native servers get none. Ad-hoc builds add `disable-library-validation` (no Team ID = every library is foreign).
The app is notarized and stapled first, then the dmg: the app opens offline after being copied.

## Tried / not tried yet

- Tried, ad-hoc build copied out of the dmg into a folder with spaces, M1 with macOS 26: onboarding, audio-mock recording, pipeline with large-v3-turbo,
  speakers and the local LLM; the signature stays valid after use. dmg 154 MB, app 424 MB.
- Developer ID signature and notarization: 0.1.0 built that way. **Not tried yet**: real mic + system audio from the release bundle, a Mac without dev tools, macOS 14/15.

## Windows installer

```bash
npm run release                 # release/<Name>-<version>-x64-setup.exe, signed. Run on Windows x64
npm run release -- --unsigned   # …-unsigned.exe: no certificate; Windows warns before it runs (SmartScreen: More info → Run anyway)
```
`scripts/release-windows.mjs` (checks, program folder, signature) + `scripts/installer.nsi` (NSIS 3, `winget install NSIS.NSIS`). It needs what `npm run app`
builds, with the Vulkan SDK, and names the command for whatever is missing.

- **Where**: `%LOCALAPPDATA%\Programs\<Name>`, for the current user, no administrator. The folder is fixed (`/D=` is ignored): updating and uninstalling delete
  it whole. User data is in `%LOCALAPPDATA%\<id>`; neither the installer nor the uninstaller touches it (the uninstaller says so).
- **App open**: the installer asks the user to quit and waits; it never closes the app, which may be recording. Silent (`/S`): exit code 2.
- **Identity**: `INSTALLED_APP_ID` (`app.gomnote`), set on the windows, the shortcuts and the notification entry; from source `local.gomnote`. **Never change it after
  the first release**: shortcuts pinned to the taskbar carry it. `isInstalled()` (`electron/main/installed.ts`) decides, not `app.isPackaged`, which only looks at the
  name of the .exe.
- **Native servers**: ggml's backends are .dll files chosen at start (`scripts/setup-native.mjs`), for two reasons: a program linked to Vulkan does not start on a PC
  without a Vulkan driver, and one built for the CPU of the build machine crashes on an older CPU. Same build when run from source.
- **Visual C++ runtime**: ONNX Runtime and the servers need `msvcp140.dll`…, which a new PC does not have. Copied from Visual Studio's Redist folder, beside the app
  and beside each server. `checkLibraries` stops the release when a program needs a library that neither ships nor is part of Windows.
- **Not shipped**: `DirectML.dll`, `dxcompiler.dll` of ONNX Runtime (35 MB; only loaded for its GPU mode, not used here).
- **Signature**: `<PREFIX>_SIGN_IDENTITY` = SHA-1 thumbprint of a code signing certificate in the user's store; signs our files, Electron's, the uninstaller and the
  setup, with a timestamp. Files Microsoft signed stay as they are.

Tried on macOS with Wine and Electron's real Windows files (the servers were stand-ins): install, update over an older version, refusal while the app is open, `/D=`
on another folder, uninstall with the data kept; the packaged CLI and ONNX Runtime start. 123 MB for a 433 MB folder without the servers.
Tried on Windows: an unsigned build, made and installed on the development PC.
**Not tried yet**: a PC without developer tools, one without a Vulkan driver, a signed build.

## Publishing a version

1. Bump `version` in `package.json`, move "Unreleased" in CHANGELOG.md.
2. `npm run release`, on macOS and on Windows.
3. Install it on a second Mac and record a short call.
4. Upload the .dmg, the .zip and the Windows setup to a GitHub release tagged `v<version>`. The .zip keeps its name: the address `npm run release` printed depends on it.
5. Only then change `src/release.ts` in `gomnote-cloud` and deploy it (format: "Update notice" in [app.md](app.md)), with the block `npm run release` printed for each platform:
   it is what tells users, and what installed Macs [install by themselves](app.md#self-update-macos). A bad release reaches everyone within a day: do step 3 first.
   A platform whose build is not uploaded yet keeps its old block: its users hear nothing until it is there.
