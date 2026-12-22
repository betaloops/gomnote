#!/usr/bin/env bash
# Everything `npm run app` needs before building, so a fresh clone only takes `npm run app`:
# checks the tools, installs npm packages, builds whisper-server, llama-server and mic-watch (mic-watch optional: a failed build only warns).
# Each step is skipped when already done; a binary is rebuilt when its pinned tag (or mic-watch's source) changes.
# Models are not downloaded here: the app does it (onboarding, then every launch).
set -euo pipefail
cd "$(dirname "$0")/.."

die() {
  echo "$*" >&2
  exit 1
}

[[ "$(uname -s)" == Darwin && "$(uname -m)" == arm64 ]] || die "Gomnote needs a Mac with Apple Silicon."
xcode-select -p >/dev/null 2>&1 || die "Xcode Command Line Tools are missing: xcode-select --install"
command -v node >/dev/null || die "Node.js ≥ 22 is missing: https://nodejs.org"
node -e 'process.exit(+process.versions.node.split(".")[0] >= 22 ? 0 : 1)' || die "Node.js ≥ 22 is needed (found $(node -v))."

# npm packages: on a fresh clone, and again when package-lock.json changes (e.g. after git pull).
mark=node_modules/.package-lock.json
if [[ ! -f "$mark" || package-lock.json -nt "$mark" ]]; then
  echo "Installing npm packages…"
  npm install
  touch "$mark"
fi

./scripts/setup-whisper.sh --if-needed
./scripts/setup-llama.sh --if-needed
# mic-watch only powers meeting detection: a failed build (e.g. a broken Swift toolchain) must not keep the app from opening.
# build.sh writes to a temp file first, so an older vendor/mic-watch stays in place and keeps working.
# The compiler's own output (hundreds of lines) goes to a log; the terminal gets the cause and the commands that fix it.
micwatch_log=vendor/mic-watch-build.log
mkdir -p vendor
if ! ./tools/mic-watch/build.sh --if-needed >/dev/null 2>"$micwatch_log"; then
  ./scripts/swift-doctor.sh "$micwatch_log" >&2
else
  rm -f "$micwatch_log"
fi
