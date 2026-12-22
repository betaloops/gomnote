#!/bin/sh
# Build mic-watch (nhận diện cuộc họp, bước 1): vendor/mic-watch.
# Không cần quyền nào (chỉ đọc trạng thái process audio của CoreAudio), nên chạy được như binary trần.
set -eu
root="$(cd "$(dirname "$0")/../.." && pwd)"
# --if-needed: do nothing when the binary exists and was built from these sources (vendor/mic-watch.src = their hash); used by `npm run app`.
# --check: only tell, by the exit code, whether it is (0) or not (1); used by release.sh.
src="$(cat "$root/tools/mic-watch/main.swift" "$root/tools/mic-watch/build.sh" | shasum -a 256 | cut -d' ' -f1)"
up_to_date() { [ -x "$root/vendor/mic-watch" ] && [ "$(cat "$root/vendor/mic-watch.src" 2>/dev/null)" = "$src" ]; }
case "${1:-}" in
  --check) up_to_date && exit 0 || exit 1 ;;
  --if-needed)
    up_to_date && exit 0
    echo "Building mic-watch…"
    ;;
esac
mkdir -p "$root/vendor"
# macOS 14: bản cũ nhất app hỗ trợ (cùng giá trị trong scripts/setup-native.mjs). Build ra file tạm rồi mv: app có thể đang chạy bản cũ.
tmp="$root/vendor/.mic-watch.$$"
trap 'rm -f "$tmp"' EXIT
swiftc -O -target arm64-apple-macos14.0 -o "$tmp" "$root/tools/mic-watch/main.swift"
codesign --force --sign - --identifier mic-watch "$tmp"
mv -f "$tmp" "$root/vendor/mic-watch"
echo "$src" >"$root/vendor/mic-watch.src"
echo "$root/vendor/mic-watch"
