#!/usr/bin/env bash
# Build vendor/<Name>.app: a copy of node_modules' Electron.app with our name, bundle id and icon,
# so the Dock, ⌘Tab, menu bar and Privacy settings show the app instead of "Electron".
# Prints the bundle path. Name/id come from src/core/app.ts (via dist/core/app.js): nothing hardcoded here.
#
# The bundle is rebuilt ONLY when its inputs change (Electron version, icon, name/id, this script):
# macOS ties the Microphone / System Audio Recording / Automation permissions to the bundle, and a
# rebuilt bundle may have to ask again.
#
# The main executable is renamed to <Name> and the bundle re-signed ad-hoc with identifier local.<id>:
# Electron's own signature says Identifier=Electron and does not bind Info.plist, so macOS' permission
# prompts (Microphone, System Audio Recording) named the app "Electron". Ad-hoc signing is
# deterministic: same inputs, same hash, so permissions survive a rebuild with unchanged inputs.
set -euo pipefail
cd "$(dirname "$0")/.."

src="node_modules/electron/dist/Electron.app"
[[ -d "$src" ]] || { echo "Electron not installed: run npm install" >&2; exit 1; }
[[ -f dist/core/app.js ]] || { echo "dist/core/app.js missing: run npm run build:app" >&2; exit 1; }

read -r name id < <(node --input-type=module -e 'const { APP } = await import("./dist/core/app.js"); console.log(APP.name, APP.id)')
icon="assets/icon.png"
bundle="vendor/$name.app"
stampFile="vendor/.$id-bundle.stamp"

electronVer="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$src/Contents/Info.plist")"
iconHash="$( [[ -f "$icon" ]] && shasum -a 256 "$icon" | cut -d' ' -f1 || echo none)"
stamp="$electronVer $iconHash $name $id $(shasum -a 256 "$0" | cut -d' ' -f1)"

if [[ -d "$bundle" && -f "$stampFile" && "$(cat "$stampFile")" == "$stamp" ]]; then
  echo "$bundle"
  exit 0
fi

echo "building $bundle (Electron $electronVer)…" >&2
mkdir -p vendor
tmp="$(mktemp -d vendor/.bundle.XXXXXX)"
trap 'rm -rf "$tmp"' EXIT
ditto "$src" "$tmp/$name.app" # keeps the frameworks' symlinks and the signature
plist="$tmp/$name.app/Contents/Info.plist"
pb() { /usr/libexec/PlistBuddy -c "$1" "$plist"; }
setOrAdd() { pb "Set :$1 $2" 2>/dev/null || pb "Add :$1 string $2"; }

setOrAdd CFBundleName "$name"
setOrAdd CFBundleDisplayName "$name"
setOrAdd CFBundleIdentifier "local.$id"
setOrAdd CFBundleExecutable "$name"
mv "$tmp/$name.app/Contents/MacOS/Electron" "$tmp/$name.app/Contents/MacOS/$name"
setOrAdd LSApplicationCategoryType "public.app-category.productivity"
setOrAdd NSMicrophoneUsageDescription "$name ghi âm giọng của bạn trong cuộc họp (track Tôi)."
setOrAdd NSAudioCaptureUsageDescription "$name ghi âm thanh của cuộc họp phát ra loa (track Họ)."
setOrAdd NSAppleEventsUsageDescription "$name đọc địa chỉ tab trình duyệt để nhận ra cuộc họp Google Meet / Zoom web."

if [[ -f "$icon" ]]; then
  set_="$tmp/$id.iconset"
  mkdir "$set_"
  for s in 16 32 128 256 512; do
    sips -z "$s" "$s" "$icon" --out "$set_/icon_${s}x${s}.png" >/dev/null
    sips -z $((s * 2)) $((s * 2)) "$icon" --out "$set_/icon_${s}x${s}@2x.png" >/dev/null
  done
  iconutil -c icns "$set_" -o "$tmp/$name.app/Contents/Resources/$id.icns"
  setOrAdd CFBundleIconFile "$id.icns"
else
  echo "warning: $icon missing, keeping Electron's icon" >&2
fi

# Last, after every change to the bundle: seals Info.plist and the icon. Helpers/frameworks keep Electron's signatures.
codesign --force --sign - --identifier "local.$id" "$tmp/$name.app" 2>&1 | { grep -v 'replacing existing signature' || true; } >&2
codesign --verify --strict "$tmp/$name.app"

rm -rf "$bundle"
mv "$tmp/$name.app" "$bundle"
echo "$stamp" >"$stampFile"
# Make Finder/Dock pick up the new name and icon instead of a cached one.
touch "$bundle"
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$bundle" >/dev/null 2>&1 || true
echo "$bundle"
