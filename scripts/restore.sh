#!/usr/bin/env bash
# Restore a zip made by scripts/backup.sh on this Mac.
#
#   ./scripts/restore.sh [file.zip] [--overwrite]
#
# No file → the newest zip in <repo>/backup/.
# Merges, never deletes:
#   - recordings/<meeting>/ and notes/<file>: copied only if not already here
#     (same name = same meeting, kept as is).
#   - data/*.json, folders.json, config.json: copied if missing here; if this
#     Mac has its own different copy it is kept, unless --overwrite (then the
#     old one is saved as <file>.before-restore-<time>).
# Honours <PREFIX>_HOME_DIR / _RECORDINGS_DIR / _OUTPUT_DIR like the app.
set -euo pipefail
cd "$(dirname "$0")/.."
repo="$PWD"

zipfile=""; overwrite=0
for a in "$@"; do
  case "$a" in
    --overwrite) overwrite=1 ;;
    -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) zipfile="$a" ;;
  esac
done
if [[ -z "$zipfile" ]]; then
  zipfile="$(ls -t backup/*.zip 2>/dev/null | head -1 || true)"
  [[ -n "$zipfile" ]] || { echo "No zip given and none in backup/" >&2; exit 1; }
fi
[[ -f "$zipfile" ]] || { echo "Not found: $zipfile" >&2; exit 1; }

id="$(node -p 'require("./package.json").name')"
prefix="$(echo "$id" | tr '[:lower:]' '[:upper:]')"
var() { local n="${prefix}_$1"; echo "${!n:-}"; }

home="$(var HOME_DIR)"; home="${home:-$HOME/Library/Application Support/$id}"
recordings="$(var RECORDINGS_DIR)"; recordings="${recordings:-$home/recordings}"
outdir="$(var OUTPUT_DIR)"; outdir="${outdir:-$home/notes}"

# The running app keeps folders/glossary/voices in memory and writes them back:
# restoring under it can be undone by its next save. Only matters for the real
# data folder (an isolated <PREFIX>_HOME_DIR is not the app's).
if [[ -z "$(var HOME_DIR)" ]] && pgrep -f "\.app/Contents/MacOS/[^/ ]+ $repo" >/dev/null; then
  echo "The app is running: quit it (tray → Quit), then run the restore again." >&2
  exit 1
fi

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
unzip -q "$zipfile" -d "$tmp"
[[ -d "$tmp/recordings" ]] || { echo "Not a backup zip (no recordings/ inside): $zipfile" >&2; exit 1; }

stamp="$(date +%Y-%m-%d-%H%M)"
added=0; skipped=0; kept=(); replaced=()

# Copy each top-level entry of $1 into $2 unless it already exists there.
merge_dir() {
  local src="$1" dst="$2" e name
  mkdir -p "$dst"
  for e in "$src"/* "$src"/.[!.]*; do
    [[ -e "$e" ]] || continue
    name="$(basename "$e")"
    [[ "$name" == .DS_Store ]] && continue
    if [[ -e "$dst/$name" ]]; then skipped=$((skipped + 1))
    else cp -Rp "$e" "$dst/"; added=$((added + 1)); fi
  done
}

before=$added
merge_dir "$tmp/recordings" "$recordings"
meetings=$((added - before))
[[ -d "$tmp/notes" ]] && merge_dir "$tmp/notes" "$outdir"

# Small state files: never silently replace this Mac's own version.
for f in data/glossary.json data/lexicon.json data/voices.json folders.json config.json; do
  [[ -f "$tmp/$f" ]] || continue
  dst="$home/$f"
  mkdir -p "$(dirname "$dst")"
  if [[ ! -e "$dst" ]]; then cp -p "$tmp/$f" "$dst"
  elif cmp -s "$tmp/$f" "$dst"; then :
  elif (( overwrite )); then mv "$dst" "$dst.before-restore-$stamp"; cp -p "$tmp/$f" "$dst"; replaced+=("$f")
  else kept+=("$f"); fi
done
[[ -f "$home/data/voices.json" ]] && chmod 600 "$home/data/voices.json"   # voiceprints: biometric

echo "Restored from $zipfile"
echo "  $meetings new meeting(s) → $recordings"
(( skipped )) && echo "  $skipped item(s) already here, left untouched"
(( ${#replaced[@]} )) && echo "  replaced (old copy saved as *.before-restore-$stamp): ${replaced[*]}"
if (( ${#kept[@]} )); then
  echo "  kept this Mac's own version of: ${kept[*]}"
  echo "  (run again with --overwrite to take the backup's version)"
fi
echo "API keys are not in the backup: enter them in Settings (⌘,)."
