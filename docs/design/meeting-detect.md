# Meeting detection

A call app holding the mic → popup asking to record; browser tab URL.

Design notes: how this part works, why, and the measurements so far.
"not measured yet" / "not tried yet" mark open work. Settled decisions: [../decisions/](../decisions/).

## Building mic-watch

`npm run app` (`scripts/bootstrap.mjs`) builds it, but a failed build only warns: the app opens without meeting detection
(`watch.ts` reports the missing binary in Settings). The compiler output goes to `vendor/mic-watch-build.log`; `scripts/swift-doctor.sh`
prints the cause and the fix commands. Seen: a Command Line Tools update left the old `usr/include/swift/module.modulemap` next to the new
`bridging.modulemap` → "redefinition of module 'SwiftBridging'", every `import Foundation` fails; also a compiler/SDK build mismatch
("this SDK is not supported by the compiler"). Fix: move the old file aside, or reinstall the Command Line Tools.

## mic-watch on Windows

`tools/mic-watch/windows/main.cpp` (C++, built by `tools/mic-watch/build-windows.mjs` with CMake + the Visual Studio C++ tools that whisper
needs anyway → `vendor/mic-watch.exe`, static C runtime). Same protocol and flags as the Swift helper, so `watch.ts` and the detector are
unchanged. WASAPI: every active capture endpoint → `IAudioSessionManager2` → sessions in `AudioSessionStateActive` (system sounds session
skipped) → process id. Like CoreAudio on macOS it only reads state: no mic opened, no permission. The session manager is activated afresh at
every poll (an enumerator from an old one may miss sessions created since).
- `bundle` (what `meetingDetect.apps` matches by prefix): the **package family name** of a packaged (MSIX) app, otherwise the executable's
  file name in lower case. Defaults (`detectTargets` in `core/config.ts`): `MSTeams_` (new Teams, `MSTeams_8wekyb3d8bbwe`), `teams.exe`
  (classic Teams), `zoom.exe`. A WebView2 process on the mic (`msedgewebview2.exe`) is reported as the app hosting it (first ancestor that is
  not WebView2), since an app built on WebView2 may capture there. An extra `exe` field (full path) is only for reading `--once` by hand.
- Browsers (step 3): `mic-watch.exe --tabs <exe>` (`adapters/meeting-detect/browser-windows.ts`) reads, with **UI Automation**, the
  address bar of every window of that browser: the first Edit control of the window's own UI, walked breadth-first, never into the
  page (Document controls skipped, so the web content's accessibility tree is not built). Windows has nothing like AppleScript's
  list of all tabs, so **only the tab in front of each window** is seen, as the bar shows it (usually without `https://`: `withScheme`
  adds it for the `webMeetings` patterns). Hence `activeOnly`: once a browser showed a meeting, `watch.ts` keeps that match while the
  browser holds the mic (switching to another tab mid-meeting does not end it); the browser releasing the mic clears it. The meeting is
  found when its tab is in front at some poll (every 5 s while the browser is on the mic), which joining usually guarantees.
  No permission (`webPermission` false: onboarding has no browser row, Settings no "macOS asks" line). Defaults: Chrome, Edge, Brave,
  Firefox (by exe name).
- `npm run app` builds it like the macOS one: a failed build only warns (log in `vendor/mic-watch-build.log`, its last lines in the terminal).
- **Not tried yet on Windows** (written on macOS, no compiler for Windows there): build, which process new Teams and Zoom capture in, whether
  mute releases the mic, whether the first Edit really is the address bar in Chrome/Edge/Brave/Firefox (and what Firefox shows), what a
  UI Automation client costs Chrome. First checks on a Windows PC: `vendor\mic-watch.exe --once` during a Teams call and a Zoom call,
  and `vendor\mic-watch.exe --tabs chrome.exe` with a Meet tab in front.

## Three steps

- `src/{domain,adapters}/meeting-detect/` detects meetings (3 steps). `tools/mic-watch` (Swift, child process,
  JSON-lines) reads CoreAudio `kAudioHardwarePropertyProcessObjectList` + `kAudioProcessPropertyIsRunningInput` (macOS 14+):
  which processes are capturing from an input, with their bundle id. **No permission needed** (Microphone/Accessibility), it does not open the mic. Polls every 250ms (`watch.ts` passes `--interval`), prints only on change;
  exits when stdin closes. `detector.ts` (pure, tested): an app in `meetingDetect.apps` (bundle prefix match: `com.microsoft.teams`
  also covers `teams2.helper`, `us.zoom.`) holds the mic ≥ `minSec` (3) → `start`; releases it ≥ `endGraceSec` (3) → `end` (shorter releases, e.g. a device
  change, don't count). Popup delay is ~3–3.5 s both ways. Thresholds of 15/10 + a 1 s poll were too slow
  (popup appeared 5–10 s into the meeting, the end was slow too; Notion ~1–2 s). Cost: testing the mic for a few seconds in Teams/Zoom also shows the popup, but the popup only asks and hides itself when
  the mic is released. A mic gap > 3 s mid-meeting (if the call app releases the mic on mute) asks whether the meeting has ended, then hides itself when the mic is back. **Not measured yet on
  real Teams/Zoom** whether mute releases the mic. `watch.ts` runs the helper. Settings → Preferences → "Meeting detection": **one** switch for call apps
  and browsers (`meetingDetect.enabled`, **on by default**) + a status line. Tried with an Electron selftest acting as the "call app": start after the threshold, end after the grace period.
  **Not tried yet with real Teams/Zoom.** Google Meet in Chrome has run for real on the dev machine (popup shows correctly).
  Step 2 popup (`prompt.ts` pure, tested; window `renderer/prompt.*`): `start` while not recording → "<App> đang họp · Ghi âm / Bỏ qua";
  `end` while recording → "Cuộc họp <App> đã kết thúc? · Dừng ghi / Tiếp tục ghi". **It only asks, never records/stops on its own.**
  One capsule (`border-radius: 999px`), everything on a single row, as Notion does it: the app icon (the artwork of `assets/icon.png`
  as inline SVG, 32 px), the question with the app's name in it, under it `APP.name` in the brand colour + a status
  (`PromptView.badge`: "Phát hiện cuộc họp" / "Đang ghi" with a pulsing red dot) — so the bar says whose question this is while the
  call app is in front — and then **one** button: the primary, the app's accent with the red recording dot, or red for "Dừng ghi".
  No second line of explanation and no second button: more than one thing to read costs more than it tells.
  The safe answer (`secondary`: Bỏ qua / Tiếp tục ghi) is the ✕ beside it, its label only a tooltip, and around that ✕ runs the
  countdown `PROMPT_TIMEOUT_MS` (10 s; hovering pauses it) as a ring (an SVG circle whose `stroke-dashoffset` is animated):
  on timeout the popup answers it by itself. If the meeting ends while the record
  question is still up → hide; if the meeting continues (mic back) while the stop question is up → hide; started/stopped some other way → hide. "Dismiss" = don't ask again
  until the app releases the mic. No `Notification`: for an unsigned app macOS shows no buttons on notifications. Window `type: "panel"`, floats
  above even a fullscreen call app, **top centre** of the screen with the pointer (10 px under the menu bar: a call app has nothing of its own there,
  and the eye is already looking at the top of the screen), `showInactive` (doesn't take focus from Teams), no sound
  (rule #2). Window level: `screen-saver` + 1 (1001 on macOS). Notion's meeting popup uses `screen-saver` (1000) in the same spot and covered ours at
  `floating` (3); Apple advises against going higher, and an app that does would still win.
  `setVisibleOnAllWorkspaces` must keep `skipTransformProcessType: true`: without it Electron turns the whole app into a `UIElement` one the first time the popup shows (measured with `lsappinfo`, Electron 45), so the Dock icon is gone and Stage Manager
  leaves the main window out until a restart. The bar sizes itself to its text, so the window must not be bigger than it: a transparent margin around the bar
  would still swallow clicks meant for the call app behind it. After every render the renderer measures the bar and reports it
  (`promptSize`, popup window only) → `PromptWindow.fit` sets the window to exactly that, still centred; until the first measurement the
  window is over-wide (`PROMPT_START_SIZE`) rather than too narrow, so the bar is never clipped.
  "Record" = nav `new` to the main window **without bringing it forward** (current folder + default tags, like ⌘N); "Stop recording" =
  `trayStop`: stops, then opens the window at the meeting (continue, or create the notes). Test mode (isolated) shows no popup.
  Step 3 browsers (`browser.ts`, tested): the process holding the mic is a browser helper (`meetingDetect.browsers`: bundle prefix
  `mic` → app `app` to query; Safari captures via `com.apple.WebKit.GPU`) → AppleScript reads the URL of every tab (`osascript`, the script checks
  `is running` itself so it **never launches the browser**) every 5 s while the browser still holds the mic → a URL matching `webMeetings` (Meet: a room
  `abc-defg-hij`, not the home page; Zoom web: `/wc/`) feeds the name ("Google Meet") into the detector like a call app. Teams web is not supported yet
  (the URL doesn't tell whether you're in a meeting). Firefox has no AppleScript tabs: not supported. Needs **Automation** permission per
  browser. Turning the switch on in Settings asks every open browser right away so the macOS dialog appears while in Settings; if the user never
  touches the switch (on by default), macOS asks the first time a browser holds the mic (tab reading waits up to 30 s for that question). Denied (-1743) → red error line in Settings, only the browser part is lost.
  Tried: the script compiles for Chrome; Safari not running → returns empty, doesn't launch; a real Meet call in Chrome → correct popup.
  Not tried yet: Edge/Brave/Arc/Safari, Zoom web.
  A self-built .app bundle that opens the mic gets blocked by macOS waiting for its own Microphone permission: to test, use an app that already has the permission.
