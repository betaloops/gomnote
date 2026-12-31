#!/usr/bin/env bash
# Build the app people install: release/<Name>-<version>-arm64.dmg, signed and notarized, and the same app as a .zip,
# which installed copies download to update themselves ("Self-update" in docs/design/app.md).
#
#   npm run release                 # Developer ID + notarization (needs the one-time setup below)
#   npm run release -- --adhoc      # no Apple account: to try the packaging, NOT to hand out
#
# One-time setup, details in docs/design/release.md:
#   1. a "Developer ID Application" certificate in the login keychain
#   2. xcrun notarytool store-credentials gomnote-notary --apple-id … --team-id …   (asks for an app-specific password)
# <PREFIX>_SIGN_IDENTITY picks the certificate when there are several; <PREFIX>_NOTARY_PROFILE another profile name.
#
# The bundle id and the Team ID are what macOS ties the Microphone / System Audio Recording / Automation permissions
# to: change either after the first release and every user is asked again.
#
# Nothing here touches dist/ or the dev app's permissions: code is compiled into a staging folder, and
# vendor/<Name>.app (make-bundle.sh: name, icon, permission texts) is only copied.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$PWD"

MIN_MACOS="14.0" # same value as scripts/setup-native.mjs and tools/mic-watch/build.sh

die() { echo "release: $*" >&2; exit 1; }
say() { echo "── $*" >&2; }

adhoc=0
for a in "$@"; do
  case "$a" in
    --adhoc) adhoc=1 ;;
    *) die "unknown option: $a (only --adhoc)" ;;
  esac
done
[[ "$(uname -sm)" == "Darwin arm64" ]] || die "Apple Silicon Mac only"

# ───────────── checks first: nothing slow runs before they pass ─────────────

[[ -f dist/core/app.js ]] || npm run build:app >&2
read -r name id domain version < <(node --input-type=module -e '
  import fs from "node:fs";
  const { APP } = await import("./dist/core/app.js");
  console.log(APP.name, APP.id, APP.domain, JSON.parse(fs.readFileSync("package.json", "utf8")).version)')
prefix="$(tr '[:lower:]' '[:upper:]' <<<"$id")"
bundleId="$(awk -F. '{ for (i = NF; i > 0; i--) printf "%s%s", $i, (i > 1 ? "." : "") }' <<<"$domain")" # gomnote.app → app.gomnote
var() { local n="${prefix}_$1"; echo "${!n:-}"; }

profile="$(var NOTARY_PROFILE)"; profile="${profile:-$id-notary}"
if (( adhoc )); then
  identity="-"
else
  identity="$(var SIGN_IDENTITY)"
  if [[ -z "$identity" ]]; then
    found="$(security find-identity -v -p codesigning | grep '"Developer ID Application:' || true)"
    [[ -n "$found" ]] || die "no \"Developer ID Application\" certificate in the keychain (docs/design/release.md). To only try the packaging: npm run release -- --adhoc"
    (( $(wc -l <<<"$found") == 1 )) || die "several Developer ID certificates, set ${prefix}_SIGN_IDENTITY to one of:"$'\n'"$found"
    identity="$(awk '{print $2}' <<<"$found")"
  fi
  xcrun notarytool history --keychain-profile "$profile" >/dev/null \
    || die "notarytool cannot sign in with the profile \"$profile\" (docs/design/release.md)"
fi

whisper="vendor/whisper.cpp/build/bin/whisper-server"
llama="vendor/llama.cpp/build/bin/llama-server"
micwatch="vendor/mic-watch"
# Missing, or built from another tag than the one pinned in its setup script (mic-watch: from other sources).
node scripts/setup-native.mjs whisper --check || die "$whisper missing or not built from the pinned tag: npm run setup:whisper"
node scripts/setup-native.mjs llama --check || die "$llama missing or not built from the pinned tag: npm run setup:llama"
./tools/mic-watch/build.sh --check || die "$micwatch missing or not built from its current source: ./tools/mic-watch/build.sh"

# A binary that runs here may not run elsewhere: linked to Homebrew, or built for this Mac's macOS only.
portable() {
  local f="$1" foreign min
  foreign="$(otool -L "$f" | tail -n +2 | awk '{print $1}' | grep -vE '^(/usr/lib/|/System/Library/|@rpath/|@loader_path/|@executable_path/)' || true)"
  [[ -z "$foreign" ]] || die "$f needs libraries users do not have (rebuild it with its setup script):"$'\n'"$foreign"
  min="$(otool -l "$f" | awk '$1 == "minos" { print $2; exit }')"
  [[ -n "$min" && "$(printf '%s\n%s\n' "$min" "$MIN_MACOS" | sort -V | tail -1)" == "$MIN_MACOS" ]] \
    || die "$f needs macOS ${min:-?}, the app supports $MIN_MACOS (rebuild it with its setup script)"
}
for f in "$whisper" "$llama" "$micwatch"; do portable "$f"; done

say "$name $version ($bundleId), $( (( adhoc )) && echo "ad-hoc signature" || echo "certificate $identity")"
npm run --silent licenses >&2 # also writes LICENSES.txt, shipped below

# ───────────── the bundle ─────────────

mkdir -p release
work="$(mktemp -d "$repo/release/.work.XXXXXX")"
trap 'rm -rf "$work"' EXIT
app="$work/dmg/$name.app"
mkdir -p "$work/dmg"
ditto "$(./scripts/make-bundle.sh)" "$app"

# Code, packages, native programs, data, licenses: the same on every system.
code="$app/Contents/Resources/app"
node scripts/stage-app.mjs "$app/Contents/Resources" "$whisper" "$llama" "$micwatch"

rm -f "$app/Contents/Resources/default_app.asar"
plist="$app/Contents/Info.plist"
pb() { /usr/libexec/PlistBuddy -c "$1" "$2"; }
pb "Set :CFBundleIdentifier $bundleId" "$plist"
pb "Set :CFBundleShortVersionString $version" "$plist"
pb "Set :CFBundleVersion $version" "$plist"
pb "Set :LSMinimumSystemVersion $MIN_MACOS" "$plist"
pb "Add :ElectronSquirrelPreventDowngrades bool true" "$plist" # self-update: never to an older version
for k in ElectronAsarIntegrity NSCameraUsageDescription NSBluetoothAlwaysUsageDescription NSBluetoothPeripheralUsageDescription; do
  pb "Delete :$k" "$plist" 2>/dev/null || true
done
node scripts/fuses.mjs "$app" # no one else's code under the app's permissions; before signing
# Helper folder names stay: Electron looks them up by them.
for h in "$app"/Contents/Frameworks/*Helper*.app; do
  kind="$(sed -nE 's/.*\((.*)\)\.app$/.\1/p' <<<"$h")"
  pb "Set :CFBundleIdentifier $bundleId.helper$kind" "$h/Contents/Info.plist"
done

# ───────────── signature: inside out, hardened runtime ─────────────

say "signing"
xattr -cr "$app"
cp assets/entitlements/*.plist "$work/"
stampOpt=--timestamp
if (( adhoc )); then
  stampOpt=--timestamp=none
  # No Team ID = every library counts as foreign. Ad-hoc builds only: the signed one keeps library validation.
  for e in app helper; do pb "Add :com.apple.security.cs.disable-library-validation bool true" "$work/$e.plist"; done
fi
sign() { codesign --force --sign "$identity" --options runtime "$stampOpt" "$@" 2>&1 | { grep -v 'replacing existing signature' || true; } >&2; }

while IFS= read -r -d '' f; do
  [[ "$(file -b "$f")" == Mach-O* ]] || continue
  case "$f" in
    "$code"/*) portable "$f" ;;
  esac
  sign "$f"
done < <(find "$code" "$app/Contents/Frameworks" -type f \( -perm +111 -o -name '*.dylib' -o -name '*.node' \) -print0)
for f in "$app"/Contents/Frameworks/*.framework; do sign "$f"; done
for h in "$app"/Contents/Frameworks/*.app; do
  case "$h" in
    *\(*) sign --entitlements "$work/helper.plist" "$h" ;;
    *) sign --entitlements "$work/app.plist" "$h" ;;
  esac
done
sign --entitlements "$work/app.plist" "$app"
codesign --verify --deep --strict "$app"
if (( ! adhoc )); then
  # The identity macOS remembers with a permission: bundle id + team, never a hash that changes with each build.
  req="$(codesign -d -r- "$app" 2>/dev/null)"
  [[ "$req" == *"identifier \"$bundleId\""* && "$req" == *"subject.OU"* ]] || die "unexpected designated requirement: $req"
fi

# ───────────── notarization, dmg ─────────────

# notarytool can exit 0 on a rejected upload: read the status.
notarize() {
  local out status sub
  say "notarizing $(basename "$1") (usually a few minutes)"
  out="$(xcrun notarytool submit "$1" --keychain-profile "$profile" --wait --output-format json)" || die "upload failed: $out"
  status="$(plutil -extract status raw - <<<"$out")"
  [[ "$status" == Accepted ]] && return
  sub="$(plutil -extract id raw - <<<"$out")"
  xcrun notarytool log "$sub" --keychain-profile "$profile" >&2 || true
  die "Apple answered \"$status\" (log above)"
}

if (( ! adhoc )); then
  ditto -c -k --keepParent "$app" "$work/app.zip"
  notarize "$work/app.zip"
  xcrun stapler staple "$app" >&2 # the copy in Applications opens offline too
  spctl --assess --type execute --verbose "$app" >&2
  rm -f "$work/app.zip"
  ditto -c -k --keepParent "$app" "$work/app.zip" # again, now with the ticket: what the self-update installs
fi

say "dmg"
ln -s /Applications "$work/dmg/Applications"
dmg="$work/$name.dmg"
hdiutil create -quiet -volname "$name" -srcfolder "$work/dmg" -fs HFS+ -format ULFO "$dmg"
if (( ! adhoc )); then
  codesign --sign "$identity" --timestamp "$dmg"
  notarize "$dmg"
  xcrun stapler staple "$dmg" >&2
fi

out="release/$name-$version-arm64$( (( adhoc )) && echo "-adhoc" || true).dmg"
mv -f "$dmg" "$out"
say "done: $(du -h "$out" | cut -f1 | tr -d ' '), sha256 $(shasum -a 256 "$out" | cut -d' ' -f1)"
if (( ! adhoc )); then
  zip="release/$name-$version-arm64.zip"
  mv -f "$work/app.zip" "$zip"
  repoUrl="$(node -p 'require("./package.json").repository.url.replace(/^git\+|\.git$/g, "")')"
  say "self-update: upload $zip next to the .dmg (release v$version on GitHub), then in RELEASES, src/release.ts of $id-cloud, last:"
  cat >&2 <<END
  "darwin-arm64": {
    version: "$version",
    notes: "",
    file: {
      url: "$repoUrl/releases/download/v$version/$(basename "$zip")",
      bytes: $(stat -f %z "$zip"),
      sha256: "$(shasum -a 256 "$zip" | cut -d' ' -f1)",
    },
  },
END
fi
(( adhoc )) && echo "Ad-hoc build: macOS blocks it on other Macs and may ask for the permissions again at each update. Do not hand it out." >&2
echo "$out"
