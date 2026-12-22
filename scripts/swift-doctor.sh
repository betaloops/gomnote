#!/usr/bin/env bash
# After a failed Swift build (tools/mic-watch/build.sh): tell the user what is wrong with the toolchain and how to fix it.
# Usage: scripts/swift-doctor.sh <build log>. Always exits 0: bootstrap goes on, the app opens without meeting detection.
# SWIFT_DOCTOR_SWIFTC overrides the compiler path ("" = missing), to try the messages without a broken toolchain.
set -uo pipefail
log="${1:-/dev/null}"

y=$'\033[33m' b=$'\033[1m' r=$'\033[0m'
[[ -t 1 ]] || y="" b="" r=""

if [[ -n "${SWIFT_DOCTOR_SWIFTC+x}" ]]; then
  swiftc="$SWIFT_DOCTOR_SWIFTC"
else
  # xcode-select first: with no developer tools, xcrun pops up the install dialog.
  swiftc=""
  xcode-select -p >/dev/null 2>&1 && swiftc="$(xcrun -f swiftc 2>/dev/null || true)"
fi
inc="${swiftc:+$(dirname "$(dirname "$swiftc")")/include/swift}"

reinstall() {
  echo "  sudo rm -rf /Library/Developer/CommandLineTools"
  echo "  xcode-select --install      # click Install in the dialog and wait for it to finish"
  echo "  ./tools/mic-watch/build.sh"
}

echo
echo "${y}${b}Warning: could not build mic-watch. The app still opens, without meeting detection.${r}"

if [[ -z "$swiftc" ]]; then
  echo "Cause: the Swift compiler is missing (Xcode Command Line Tools not installed, or still installing)."
  echo "Fix:"
  echo "  xcode-select --install"
  echo "  ./tools/mic-watch/build.sh"
elif [[ -f "$inc/module.modulemap" && -f "$inc/bridging.modulemap" ]]; then
  # Seen: a Command Line Tools update added bridging.modulemap but left the old module.modulemap behind
  # → "redefinition of module 'SwiftBridging'", then every `import Foundation` fails.
  echo "Cause: the Swift toolchain has a leftover file from an older version: module.modulemap and"
  echo "bridging.modulemap both exist in $inc (\"redefinition of module 'SwiftBridging'\")."
  echo "Fix: move the old file aside, then build again:"
  echo "  sudo mv \"$inc/module.modulemap\" \"$inc/module.modulemap.old\""
  echo "  ./tools/mic-watch/build.sh"
  echo "If it still fails (\"this SDK is not supported by the compiler\"), reinstall the Command Line Tools:"
  reinstall
elif grep -q "this SDK is not supported by the compiler" "$log" 2>/dev/null; then
  echo "Cause: the Swift compiler and the macOS SDK come from different versions (a partial Command Line Tools update)."
  echo "Fix: reinstall the Command Line Tools:"
  reinstall
else
  echo "Cause: unknown. First errors:"
  grep -m 3 "error:" "$log" 2>/dev/null | sed 's/^/  /'
  echo "If the errors point into the toolchain or SDK (not into tools/mic-watch), reinstall the Command Line Tools:"
  reinstall
fi

echo "Then turn Meeting detection off and on again in Settings (or restart the app)."
[[ "$log" != /dev/null ]] && echo "Full compiler output: $log"
exit 0
