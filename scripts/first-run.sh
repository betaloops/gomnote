#!/usr/bin/env bash
# Open the app as on a brand-new Mac, beside the one you use: its own app home (config, glossary,
# folders, keys, app-state.json), recordings and notes in a throw-away folder. The onboarding shows
# because there is no config.json yet. Models are the real app home's and vendor/ builds the repo's, so the
# onboarding has nothing to download (point <PREFIX>_MODELS_DIR at an empty folder to see it ask; <PREFIX>_RAM_GB, <PREFIX>_FREE_GB: another computer).
#
#   ./scripts/first-run.sh            # new folder each time
#   ./scripts/first-run.sh /tmp/fresh # reuse it: quit halfway → onboarding again; finished → not
#
# Permissions (Micro, Ghi âm thanh hệ thống) belong to the bundle, not to this folder: to see the
# macOS questions again, `tccutil reset Microphone local.<id>` (and ScreenCapture).
set -euo pipefail
cd "$(dirname "$0")/.."

prefix="$(node -p 'require("./package.json").name.toUpperCase()')"
id="$(node -p 'require("./package.json").name')"
dir="${1:-$(mktemp -d "${TMPDIR:-/tmp}/${id}-first-run.XXXXXX")}"
mkdir -p "$dir"
echo "first run in $dir" >&2

export "${prefix}_HOME_DIR=$dir/home"
export "${prefix}_RECORDINGS_DIR=$dir/recordings"
export "${prefix}_OUTPUT_DIR=$dir/notes"
models="${prefix}_MODELS_DIR"
export "$models=${!models:-$HOME/Library/Application Support/$id/models}"
exec ./scripts/run-app.sh
